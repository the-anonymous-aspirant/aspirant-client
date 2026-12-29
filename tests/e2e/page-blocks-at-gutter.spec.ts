import { test, expect, type Page, type Route } from '@playwright/test';

import { seedAdminSession } from './helpers/mockBackend';

/**
 * UX walk 2026-12-29, AG:1 (system_3 #15198; §3.114, §3.121, §3.122 P5).
 *
 * Every page-level block starts at the page gutter, the h1's left edge, and on
 * a phone a card takes the column's full width. The gutter specs
 * (helpers/pageGutter.ts) read the LEFTMOST edge on a page, so a block inset to
 * the right of the gutter passed them: here each named block is measured on
 * its own. A play surface (a game board, the quiz in play) may stay centred
 * inside its own card, so none is measured.
 *
 * Every /api call is answered here (a catch-all 404), as an administrator, so
 * the admin-only cards render too.
 */

type Block = { sel: string; full?: boolean; left?: boolean };
const PAGES: Array<{ path: string; blocks: Block[] }> = [
  { path: '/admin', blocks: [{ sel: '.application-list > :first-child' }] },
  { path: '/member', blocks: [{ sel: '.application-list > :first-child' }] },
  { path: '/applications', blocks: [{ sel: '.application-list > :first-child' }] },
  { path: '/quizzes', blocks: [{ sel: '.quiz-list > :first-child' }] },
  { path: '/games', blocks: [{ sel: '.game-list > :first-child' }] },
  { path: '/applications/transparencymapper', blocks: [{ sel: '.drag-drop-area', full: true }] },
  ...['tech', 'people', 'conflicts'].map((q) => ({
    path: `/quizzes/timeline-${q}`,
    blocks: [
      { sel: '.mode-selector h3', left: true },
      { sel: '.mode-buttons > .mode-btn', full: true },
    ],
  })),
  {
    path: '/games/flappyduo',
    blocks: [
      { sel: '.game-instructions', full: true },
      { sel: '.high-scores-panel', full: true },
    ],
  },
  {
    path: '/games/easter-hunt',
    blocks: [
      { sel: '.tab-bar > :first-child' },
      { sel: '.hunt-status > :first-child', left: true },
      // The admin's idle state: the start form itself, not only its heading.
      { sel: '[data-test="hunt-start-form"]' },
      { sel: '.rules-content', full: true },
    ],
  },
  {
    path: '/games/wordweaver',
    blocks: [
      { sel: '.admin-visualization', full: true },
      { sel: '.score', full: true },
    ],
  },
  { path: '/applications/emotional-excellence', blocks: [{ sel: '.comment-section', full: true }] },
];

async function open(page: Page, path: string, width: number, theme: 'light' | 'dark') {
  await page.route(/\/api\//, (route: Route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'not_found', message: 'not stubbed' } }),
    })
  );
  await seedAdminSession(page);
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
  await page.goto(path);
  await page.locator('.fade-in h1').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}

/** The h1's left edge and the routed view's column (its root's box). */
function column(page: Page) {
  return page.evaluate(() => {
    const root = [...document.querySelectorAll<HTMLElement>('.fade-in')].find((e) =>
      e.querySelector('h1')
    )!;
    const r = root.getBoundingClientRect();
    return {
      h1: root.querySelector('h1')!.getBoundingClientRect().left,
      left: r.left,
      width: r.width,
    };
  });
}

test.describe('#15198 AG:1: page blocks start at the page gutter', () => {
  test.skip(({ isMobile }) => isMobile, 'sets its own widths');

  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      for (const p of PAGES) {
        test(`${p.path} at ${width}, ${theme}`, async ({ page }) => {
          await open(page, p.path, width, theme);
          const col = await column(page);
          expect(Math.abs(col.h1 - col.left), 'the h1 is on the gutter').toBeLessThanOrEqual(0.5);
          // Soft, so a run reports every block that is off, not only the
          // first: the negative control on origin/main then shows each one bite.
          for (const b of p.blocks) {
            const el = page.locator(b.sel).first();
            await expect(el, b.sel).toBeVisible();
            const box = (await el.boundingBox())!;
            expect
              .soft(
                Math.abs(box.x - col.h1),
                `${b.sel} starts at ${box.x.toFixed(1)}, the h1 at ${col.h1.toFixed(1)}`
              )
              .toBeLessThanOrEqual(0.5);
            if (b.full && width < 640) {
              expect
                .soft(
                  Math.abs(box.width - col.width),
                  `${b.sel} is ${box.width.toFixed(1)} of the ${col.width.toFixed(1)}px column`
                )
                .toBeLessThanOrEqual(1);
            }
            if (b.left) {
              const align = await el.evaluate((n) => getComputedStyle(n).textAlign);
              expect.soft(['left', 'start'], `${b.sel} reads ${align}`).toContain(align);
            }
          }
        });
      }
    }
  }
});
