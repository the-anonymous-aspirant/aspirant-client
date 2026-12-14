import { test, expect, type Page, type Route } from '@playwright/test';
import { seedAdminSession } from './helpers/mockBackend';

/** Admin → System health (system_3 #14320, UX walk 2026-12-14 AA.1).
 *
 *  1. The "Containers" heading sits on the page ground, outside any card, but
 *     it kept the amber made for headings on the dark card: 1.41:1 on the
 *     light page. It now takes the page's heading ink, as the h1 does, and
 *     must clear 4.5:1 against what it actually sits on, in both themes and
 *     in both of its headers (the containers read, and the read that failed).
 *  2. The status pills put white text on --feedback-success (2.67:1) and
 *     --feedback-error (3.59:1). Each pill's text must clear 4.5:1 on its own
 *     fill, for every class the server can send.
 *
 *  Contrast is measured on computed colours, alpha composited over the first
 *  painted ancestor, so a heading whose ink equals its ground scores 1:1. */

const json = (route: Route, body: Record<string, any>) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

// One check per pill class: `/health`'s database check sends "connected",
// "error" or "unavailable"; other checks may send "healthy" or "unhealthy".
const CHECKS = {
  database: 'connected',
  cache: 'error',
  queue: 'healthy',
  store: 'unhealthy',
  mail: 'unavailable',
};

async function open(page: Page, theme: 'light' | 'dark', opts: { containersFail?: boolean } = {}) {
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.route(/\/api\//, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.route(/\/api\/health$/, (route) => json(route, { status: 'ok', service: 'server', checks: CHECKS }));
  await page.route(/\/api\/system\/containers$/, (route) =>
    opts.containersFail
      ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
      : json(route, {
          containers: [{ name: 'aspirant-online-server-1', status: 'running', cpu_percent: 3.2, memory_usage_mb: 120, memory_limit_mb: 512, memory_percent: 23, network_rx_mb: 1.5, network_tx_mb: 2.5, uptime: '3 days' }],
        })
  );
  await page.route(/\/api\/system\/disk$/, (route) => json(route, {
    disks: [{ mount: '/', label: 'Root', total_gb: 100, used_gb: 40, free_gb: 60, percent_used: 40 }],
    volumes: [],
    images: { total_count: 3, total_size_mb: 900 },
  }));
  await page.route(/\/api\/system\/db-stats$/, (route) => json(route, {
    data: { table_count: 1, total_rows: 3, total_size_mb: 1, tables: [{ name: 'users', rows: 3, size_mb: 1 }] },
  }));
  await seedAdminSession(page);
  await page.goto('/admin/system-health');
  await expect(page.locator('.section-header').getByRole('heading', { name: 'Containers' })).toBeVisible();
  await expect(page.locator('[data-test="database-check"]')).toHaveText('connected');
}

/** Contrast of each element's text against the first painted ancestor (the
 *  pill's own fill for a pill; the page for the section heading). */
async function ratios(page: Page, selector: string): Promise<{ text: string; ratio: number; ink: string; ground: string }[]> {
  return page.locator(selector).evaluateAll((els) => {
    const parse = (c: string): number[] => {
      const nums = (c.match(/[\d.]+/g) || []).map(Number);
      if (c.startsWith('color(srgb')) return [nums[0] * 255, nums[1] * 255, nums[2] * 255, nums.length > 3 ? nums[3] : 1];
      return [nums[0], nums[1], nums[2], nums.length > 3 ? nums[3] : 1];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    return els.map((el) => {
      let bgEl: Element | null = el;
      while (bgEl && parse(getComputedStyle(bgEl).backgroundColor)[3] === 0) bgEl = bgEl.parentElement;
      // Nothing painted up to <html>: the canvas is white.
      const groundCss = bgEl ? getComputedStyle(bgEl).backgroundColor : 'rgb(255, 255, 255)';
      const bg = parse(groundCss);
      const inkCss = getComputedStyle(el).color;
      const [r, g, b, a] = parse(inkCss);
      const ink = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
      const [l1, l2] = [lum(ink), lum(bg)].sort((x, y) => y - x);
      return {
        text: (el.textContent || '').trim(),
        ratio: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100,
        ink: inkCss,
        ground: groundCss,
      };
    });
  });
}

for (const theme of ['light', 'dark'] as const) {
  for (const state of ['loaded', 'read-failed'] as const) {
    test(`the Containers heading clears 4.5:1 on the page (${theme}, ${state})`, async ({ page }) => {
      await open(page, theme, { containersFail: state === 'read-failed' });
      if (state === 'read-failed') await expect(page.locator('[data-test="read-failed-containers"]')).toBeVisible();
      const got = await ratios(page, '.section-header h3');
      console.log(`section heading ${theme} ${state}: ${JSON.stringify(got)}`);
      expect(got).toHaveLength(1);
      expect(got[0].ratio, `Containers heading ink ${got[0].ink} on ${got[0].ground} (${theme})`).toBeGreaterThanOrEqual(4.5);
      // The page's heading ink, the same as the h1's.
      const h1 = await page.locator('h1').evaluate((el) => getComputedStyle(el).color);
      expect(got[0].ink, 'the section heading takes the page heading ink').toBe(h1);
    });
  }

  test(`every status pill's text clears 4.5:1 on its own fill (${theme})`, async ({ page }) => {
    await open(page, theme);
    const got = await ratios(page, '.status-badge');
    console.log(`status pills ${theme}: ${JSON.stringify(got)}`);
    expect(got.map((g) => g.text).sort()).toEqual(Object.values(CHECKS).sort());
    for (const g of got) {
      expect(g.ratio, `"${g.text}" pill: ${g.ink} on ${g.ground} (${theme})`).toBeGreaterThanOrEqual(4.5);
    }
  });
}
