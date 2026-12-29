import { test, expect, type Page, type Route } from '@playwright/test';
import {
  seedAdminSession,
  dismissMobileSidebarIfPresent,
  openMobileSidebarIfPresent,
  installBrowserFlowsMocks,
  seedBrowserFlows,
  seedBrowserFlowRuns,
  seedBrowserFlowHealth,
  seedBrowserFlowRunDetail,
} from './helpers/mockBackend';

/**
 * UX walk 12-29 (G), system_3 #15199, design ack c99507 (with c99509).
 *
 * AA8: admin headings on §3.120 Q1's steps, by role. A section heading on the
 * page ground is --text-lg (19.2px) bold in the page ink, like the Users
 * page's "Existing Users". A heading on a dark card is --text-md (16.8px) bold
 * in the card heading ink. Each page title matches the Users page title.
 * Before: Christmas Control's three sections were 16px (`--font-size-md` named
 * no token). Flow detail's h1 was an amber 25.6px w600 and its card h2s were
 * 16px w600. Run forensic's h1 was amber w600 and its section h2s were amber
 * 16px on the light page (1.41:1).
 *
 * AA.5: the logo tile's fallback. When the logo does not arrive (no url once
 * the asset batch settles, or bytes that do not decode), the tile shows one
 * bold "A" on the brand ground in the same held box. It never shows while the
 * batch is pending. Before: an empty neutral box, or the browser's
 * broken-image mark.
 */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);

const THEMES = ['light', 'dark'] as const;
const WIDTHS = [390, 1440] as const;

type Theme = (typeof THEMES)[number];

async function setUp(page: Page, width: number, theme: Theme) {
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
}

// ---------------------------------------------------------------- AA8

const FLOW = {
  id: 'flow-a',
  name: 'berlinstartupjobs.com',
  enabled: true,
  input_schema: { type: 'object', properties: { keyword: { type: 'string' } } },
  output_schema: { title: { type: 'string' } },
  created_at: '2026-07-01T09:00:00Z',
};
const RUN = {
  id: 'run-1',
  flow_id: FLOW.id,
  started_at: '2026-06-01T00:00:00Z',
  completed_at: '2026-06-01T00:00:30Z',
  status: 'failed',
  input_payload: {},
  output_rows_count: 0,
  errors: [{ message: 'selector not found' }],
  proxy_used: null,
  user_agent_used: null,
  location_used: null,
};

function christmasControl() {
  return {
    total: 7,
    solved: 0,
    sentence: '',
    cards: Array.from({ length: 7 }, (_, i) => ({
      number: i + 1,
      word: '',
      has_picture: false,
      width: 400,
      height: 300,
      state: i === 0 ? 'current' : 'locked',
      solved_at: null,
      opens_at: null,
    })),
    now: '2026-12-01T09:00:00Z',
  };
}

async function stubAdminData(page: Page) {
  await page.route(/\/api\//, (route: Route) => route.fulfill({ status: 204, body: '' }));
  await page.route(/\/api\/christmas\/control$/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(christmasControl()),
    })
  );
  await installBrowserFlowsMocks(page);
  // installBrowserFlowsMocks resets its seeds, so seed after it.
  seedBrowserFlows([FLOW]);
  seedBrowserFlowRuns([RUN]);
  seedBrowserFlowHealth(FLOW.id, { total_runs: 1, success_rate: 0, avg_duration_ms: 30000 });
  seedBrowserFlowRunDetail(RUN.id, [
    {
      id: 'a1',
      step_order: 1,
      action_type: 'goto',
      selector: 'https://example.com',
      succeeded: true,
      duration_ms: 1200,
    },
  ]);
}

type Style = { size: string; weight: string; color: string };
const styleOf = (page: Page, sel: string) =>
  page
    .locator(sel)
    .first()
    .evaluate((el): Style => {
      const cs = getComputedStyle(el);
      // To 0.1px: WebKit reports the 1.2rem step as 19.200001px.
      const size = `${Math.round(parseFloat(cs.fontSize) * 10) / 10}px`;
      return { size, weight: cs.fontWeight, color: cs.color };
    });

/** The card heading ink, resolved the way a card heading resolves it. */
const cardInk = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--text-heading-card)';
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });

const HEADING_PAGES = [
  {
    path: '/admin/christmas/control',
    page: ['#christmas-opens-h', '#christmas-go-back-h', '#christmas-sentence-h'],
    card: [] as string[],
  },
  {
    path: `/admin/browser-flows/${FLOW.id}`,
    page: [] as string[],
    card: [
      '[data-test="rows-returned-sparkline-section"] h2',
      '[data-test="flow-schemas"] .schema-block:nth-of-type(1) h2',
      '[data-test="flow-schemas"] .schema-block:nth-of-type(2) h2',
      '[data-test="runs-section"] h2',
    ],
  },
  {
    path: `/admin/browser-flows/${FLOW.id}/runs/${RUN.id}`,
    page: [
      '[data-test="run-errors"] h2',
      '[data-test="outputs-section"] h2',
      '[data-test="trace-section"] h2',
    ],
    card: [] as string[],
  },
];

test.describe('#15199 AA8: admin headings on the §3.120 steps, by role', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      for (const p of HEADING_PAGES) {
        test(`${p.path} at ${width}, ${theme}`, async ({ page }) => {
          await setUp(page, width, theme);
          await seedAdminSession(page);
          await stubAdminData(page);

          // The references: the Users page's title and its page-level section.
          await page.goto('/admin/users');
          await dismissMobileSidebarIfPresent(page);
          await page.locator('.fade-in h1').first().waitFor();
          const title = await styleOf(page, '.fade-in h1');
          const section = await styleOf(page, 'h2:text("Existing Users")');
          expect(section.size, 'the reference section heading is --text-lg').toBe('19.2px');

          await page.goto(p.path);
          await dismissMobileSidebarIfPresent(page);
          await page.locator('.fade-in h1').first().waitFor();
          for (const sel of [...p.page, ...p.card])
            await expect(page.locator(sel).first(), sel).toBeVisible();

          // Soft, so a run lists every heading that is off, not only the first.
          expect
            .soft(await styleOf(page, '.fade-in h1'), 'the page title matches the Users title')
            .toEqual(title);
          for (const sel of p.page) {
            expect
              .soft(await styleOf(page, sel), `${sel}: a page section, like "Existing Users"`)
              .toEqual(section);
          }
          const ink = await cardInk(page);
          for (const sel of p.card) {
            expect
              .soft(
                await styleOf(page, sel),
                `${sel}: a card heading, --text-md bold in the card ink`
              )
              .toEqual({ size: '16.8px', weight: '700', color: ink });
          }
        });
      }
    }
  }
});

// ---------------------------------------------------------------- AA.5

type AssetMode = 'hold' | 'missing' | 'undecodable' | 'image';

/** Every /api/fetch-object/ answer in one mode. 'hold' never answers, so the
 *  batch stays pending; 'missing' is a 404 (no url); 'undecodable' is a 200
 *  whose bytes are not an image (a url whose <img> errors); 'image' is a PNG. */
async function assets(page: Page, mode: AssetMode) {
  await page.route(/\/api\//, (route: Route) => route.fulfill({ status: 204, body: '' }));
  await page.route(/\/api\/fetch-object\//, (route: Route) => {
    if (mode === 'hold') return; // never fulfilled
    if (mode === 'missing')
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    if (mode === 'undecodable')
      return route.fulfill({ status: 200, contentType: 'text/plain', body: 'not an image' });
    return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  });
}

const logoBox = (page: Page) =>
  page.locator('.logo-container > .aspiring-hand-logo').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
  });

/** What the tile shows, in words, for a failure message. */
const tileState = (page: Page) =>
  page.locator('.logo-container > .aspiring-hand-logo').evaluate((el) => {
    if (el.matches('[data-test="logo-monogram"]')) return 'monogram';
    if (el instanceof HTMLImageElement)
      return el.complete && el.naturalWidth === 0 ? 'broken-image mark' : 'image';
    return `empty box (${el.className})`;
  });

const amberOf = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--brand-primary)';
    probe.style.color = 'var(--text-on-fixed-light)';
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const out = { ground: cs.backgroundColor, ink: cs.color };
    probe.remove();
    return out;
  });

async function openLogo(page: Page, width: number) {
  await page.goto('/');
  if (width < 768) await openMobileSidebarIfPresent(page);
  else await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('.logo-container > .aspiring-hand-logo')).toBeVisible();
}

async function expectMonogram(page: Page, expectedPx: number) {
  const tile = page.locator('[data-test="logo-monogram"]');
  await expect
    .poll(() => tileState(page), { message: 'the tile shows the monogram' })
    .toBe('monogram');
  await expect(page.getByRole('img', { name: 'The Aspirant' })).toBeVisible();
  const letter = tile.locator('.logo-monogram__letter');
  await expect(letter).toHaveText('A');
  await expect(letter).toHaveAttribute('aria-hidden', 'true');
  const { ground, ink } = await amberOf(page);
  // Poll: the box carries `transition: all`, so its ground fades in.
  await expect.poll(() => tile.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(ground);
  const s = await letter.evaluate((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      color: cs.color,
      weight: cs.fontWeight,
      size: parseFloat(cs.fontSize),
      w: r.width,
      h: r.height,
    };
  });
  expect(s.color, 'dark ink on the amber (P12)').toBe(ink);
  expect(s.weight, 'bold').toBe('700');
  // About half the tile's visible height: 75px laid on its side, 86px collapsed.
  expect(
    Math.abs(s.size - expectedPx / 2),
    `${s.size}px is about half of ${expectedPx}px`
  ).toBeLessThanOrEqual(2);
  // Upright: a monospace "A" is taller than it is wide; turned, it is wider.
  expect(s.h, 'the letter reads upright').toBeGreaterThan(s.w);
}

test.describe('#15199 AA.5: the logo tile falls back to a monogram on failure', () => {
  test('pending: no letter while the asset batch is in flight, and the held box', async ({
    page,
  }) => {
    await setUp(page, 1440, 'light');
    await assets(page, 'hold');
    await openLogo(page, 1440);
    await page.waitForTimeout(1000);
    await expect(page.locator('[data-test="logo-monogram"]')).toHaveCount(0);
    await expect(page.locator('.logo-container .aspiring-hand-logo.logo-pending')).toBeVisible();
  });

  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      for (const mode of ['missing', 'undecodable'] as const) {
        test(`${mode === 'missing' ? 'no url' : 'bytes that do not decode'}: the monogram at ${width}, ${theme}`, async ({
          page,
        }) => {
          await setUp(page, width, theme);
          await assets(page, mode);
          await openLogo(page, width);
          await expectMonogram(page, 75);
        });
      }
    }
  }

  for (const mode of ['missing', 'undecodable'] as const) {
    test(`${mode === 'missing' ? 'no url' : 'bytes that do not decode'}: collapsed to 45px, the monogram still reads, and the click still collapses`, async ({
      page,
    }) => {
      await setUp(page, 1440, 'light');
      await assets(page, mode);
      await openLogo(page, 1440);
      await expect.poll(() => tileState(page)).toBe('monogram');
      await page.getByRole('img', { name: 'The Aspirant' }).click();
      await expect(page.locator('[data-test="logo-monogram"]')).toHaveClass(/collapsed/);
      await expect.poll(async () => (await logoBox(page)).w).toBe(45);
      await expectMonogram(page, 86);
    });
  }

  test('one box across pending, loaded and failed: nothing below the tile moves', async ({
    browser,
  }) => {
    const boxes: Record<string, { w: number; h: number; nav: number }> = {};
    for (const mode of ['hold', 'image', 'missing', 'undecodable'] as const) {
      const page = await browser.newPage();
      await setUp(page, 1440, 'light');
      await assets(page, mode);
      await openLogo(page, 1440);
      if (mode === 'image') await expect.poll(() => tileState(page)).toBe('image');
      if (mode === 'missing' || mode === 'undecodable')
        await expect.poll(() => tileState(page)).toBe('monogram');
      // Let the box's own transition settle.
      await page.waitForTimeout(600);
      const nav = await page
        .locator('.nav-links')
        .evaluate((el) => Math.round(el.getBoundingClientRect().top));
      boxes[mode] = { ...(await logoBox(page)), nav };
      await page.close();
    }
    expect(boxes.image, 'loaded = pending').toEqual(boxes.hold);
    expect(boxes.missing, 'no url = pending').toEqual(boxes.hold);
    expect(boxes.undecodable, 'undecodable = pending').toEqual(boxes.hold);
  });
});
