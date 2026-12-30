import { test, expect } from '@playwright/test';
import { expectSignedInGutter, measure, open, type Geometry } from './helpers/pageGutter';

/**
 * #9192 (§3.121, §3.114) — one page gutter at the root. `#app`'s padding
 * stacked on each view's own, so a phone's first content edge sat anywhere
 * from x = 44 to 64, every short page scrolled 64 px past nothing (the
 * padding sat outside `#myVapp`'s 100vh), and the first heading's y ran from
 * 48 to 203 by route. Asserts the outcome on all 9 public routes: one content
 * edge, one title y, no scroll on a page that fits, nothing centred. Logs a
 * GUTTER line per route and theme so a capture states which code it measured.
 */

const ROUTES = [
  '/',
  '/login',
  '/verify-email',
  '/reset-password',
  '/signup',
  '/forgot-password',
  '/resend-verification',
  '/support',
  '/no-such-page',
];

/** Routes whose content fits a 900 px (desktop) and 844 px (phone) window. */
const FITS = ['/login', '/verify-email', '/reset-password', '/signup', '/forgot-password', '/resend-verification', '/no-such-page'];


for (const theme of ['light', 'dark'] as const) {
  test.describe(`#9192 one page gutter (${theme})`, () => {
    test('every public route: one content edge, one title y, nothing centred, no phantom scroll', async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      const phone = (page.viewportSize()?.width ?? 1280) < 768;
      // The spec's windows: 1440x900, and the phone at 390x844 (the iPhone 13
      // project's own viewport is 390x664, the screen less browser chrome).
      await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      const rows: Array<Geometry & { path: string }> = [];
      for (const path of ROUTES) {
        await open(page, path, theme);
        const g = await measure(page);
        rows.push({ path, ...g });
        console.log(
          `GUTTER ${info.project.name} ${theme} ${path} edge=${g.edge} title=${g.titleTop} ` +
            `scroll=${g.scrollHeight}/${g.innerHeight} toggle=${g.toggleBottom} centred=${g.centred.join(',') || '-'}`,
        );
      }

      const edges = new Set(rows.map((r) => r.edge));
      expect([...edges], 'one first-content edge across routes').toHaveLength(1);
      if (phone) expect(rows[0].edge, 'phone gutter is --space-md').toBe(16);

      const tops = rows.map((r) => r.titleTop);
      expect(Math.max(...tops) - Math.min(...tops), `title tops ${tops.join(', ')}`).toBeLessThanOrEqual(1);
      // The title clears the fixed chrome on a phone (the drawer toggle).
      for (const r of rows) if (r.toggleBottom !== null) expect(r.titleTop, `${r.path} title under the toggle`).toBeGreaterThan(r.toggleBottom);

      for (const r of rows) {
        expect(r.titleAlign, `${r.path} title aligns left`).not.toBe('center');
        expect(r.centred, `${r.path} centred text blocks`).toEqual([]);
      }

      for (const r of rows.filter((x) => FITS.includes(x.path)))
        expect(r.scrollHeight, `${r.path} scrolls past nothing`).toBe(r.innerHeight);
    });
  });
}


/** The signed-in hubs (system_3 #9286, §3.121): the same gutter, title y and
 *  no page-level centring as the public routes, under an admin session. */
const HUBS = ['/member', '/admin', '/applications', '/applications/games', '/applications/quizzes'];

for (const theme of ['light', 'dark'] as const) {
  test.describe(`#9286 signed-in hubs take the one gutter (${theme})`, () => {
    test('every hub: the public edge and title y, nothing centred, no scroll past the content', async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      const phone = (page.viewportSize()?.width ?? 1280) < 768;
      await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await expectSignedInGutter(page, info, theme, HUBS);
    });
  });
}

test('the sidebar nav stays centred in its column (the #app centring it used to inherit)', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1280) < 768, 'the desktop column; the phone drawer is the same component');
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '/', 'light');
  const rows = await page.evaluate(() => {
    const col = document.querySelector('.nav-links')!.getBoundingClientRect();
    const mid = (r: DOMRect) => r.left + r.width / 2;
    return Array.from(document.querySelectorAll<HTMLElement>('.nav-links a')).map((a) => {
      // The label span is a flex column as wide as the link, so measure the
      // text run itself; the icon only moves with text-align when it is the
      // loaded <img> (its placeholder is a block).
      // By its id: an icon that does not draw is a glyph span before the
      // label (system_3 #15234).
      const label = a.querySelector('#sidebar-link') as HTMLElement;
      const text = document.createRange();
      text.selectNodeContents(label);
      const icon = a.querySelector('img') as HTMLElement | null;
      return {
        label: label.textContent!.trim(),
        labelOff: Math.round(mid(text.getBoundingClientRect()) - mid(col)),
        iconOff: icon ? Math.round(mid(icon.getBoundingClientRect()) - mid(col)) : 0,
      };
    });
  });
  console.log(`SIDEBAR ${rows.map((r) => `${r.label}:${r.labelOff}/${r.iconOff}`).join(' ')}`);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    expect(Math.abs(r.labelOff), `${r.label} label centred`).toBeLessThanOrEqual(1);
    expect(Math.abs(r.iconOff), `${r.label} icon centred`).toBeLessThanOrEqual(1);
  }
});
