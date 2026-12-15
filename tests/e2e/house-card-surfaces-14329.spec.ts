import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import {
  dismissMobileSidebarIfPresent,
  seedAdminSession,
  seedTrustedSession,
  seedViewerSession,
} from './helpers/mockBackend';

/**
 * system_3 #14329, UX walk of 2026-12-14 AG.1 (design ack c91835): the
 * information cards on the application, quiz and game pages are the house
 * card in both themes — the dark card fill, the amber border, the amber
 * heading — like the cards beside them: Constellations' two identity cards,
 * the SQL quiz's question card, the timeline quizzes' Leaderboard, Flappy
 * Duo's instructions and High Scores, and WordWeaver's "Admin
 * Visualization". The play surfaces themselves are unchanged.
 *
 * Every line of text in a card is read against what it actually sits on (the
 * card, or an inner surface over it, composited on a canvas), and must reach
 * 4.5:1. Every /api call is answered here; names are invented.
 */

const json = (status: number, body: unknown) => (route: Route) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

type Surface = {
  name: string;
  path: string;
  card: string;
  heading?: string;
  open: (page: Page) => Promise<void>;
};

const SURFACES: Surface[] = [
  {
    name: 'Constellations identity cards',
    path: '/applications/constellations',
    card: '.constellations-card',
    heading: '.constellations-card-title',
    open: async (page) => {
      await page.route(/\/api\//, (r) => r.fulfill({ status: 204, body: '' }));
      await page.route('**/api/constellations/profile', json(200, { game_username: 'walk-player' }));
      await seedTrustedSession(page);
    },
  },
  {
    name: 'SQL quiz question card',
    path: '/quizzes/sql',
    card: '.quiz-container',
    heading: '.quiz-container h2',
    open: async (page) => {
      await page.route(/\/api\//, json(404, {}));
      await seedViewerSession(page);
    },
  },
  {
    name: 'timeline Leaderboard',
    path: '/quizzes/timeline-tech',
    card: '.leaderboard-section',
    heading: '.leaderboard-section h4',
    open: async (page) => {
      await page.route(/\/api\//, json(200, {}));
      await seedTrustedSession(page);
    },
  },
  {
    name: 'Flappy Duo instructions',
    path: '/games/flappyduo',
    card: '.game-instructions',
    open: async (page) => {
      await page.route(/\/api\//, json(404, {}));
      await seedViewerSession(page);
    },
  },
  {
    name: 'Flappy Duo High Scores',
    path: '/games/flappyduo',
    card: '[data-test="high-scores"]',
    heading: '[data-test="high-scores"] h3',
    open: async (page) => {
      await page.route(/\/api\//, json(404, {}));
      await seedViewerSession(page);
    },
  },
  {
    name: 'WordWeaver Admin Visualization',
    path: '/games/wordweaver',
    card: '.admin-visualization',
    heading: '.admin-visualization h3',
    open: async (page) => {
      await page.route(/\/api\//, json(404, {}));
      await page.route(
        (url) => url.pathname.startsWith('/api/fetch-object/'),
        (route) => route.fulfill({ status: 200, contentType: 'audio/mpeg', body: Buffer.alloc(0) })
      );
      await page.route((url) => url.pathname === '/api/games/scores', json(200, { items: [] }));
      await seedAdminSession(page);
    },
  },
];

/** A token's value as the page resolves it, normalised by a probe element. */
async function token(page: Page, name: string, prop: 'backgroundColor' | 'color' = 'backgroundColor') {
  return page.evaluate(
    ({ name, prop }) => {
      const probe = document.createElement('span');
      probe.style[prop] = `var(${name})`;
      document.body.appendChild(probe);
      const c = getComputedStyle(probe)[prop];
      probe.remove();
      return c;
    },
    { name, prop }
  );
}

/** Every element holding its own visible text, with the contrast of its ink
 *  against the surface under it (each translucent layer composited down to the
 *  first opaque one, on a 1px canvas). */
async function inkContrasts(card: Locator) {
  return card.evaluate((root) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    const paint = (layers: string[]) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const l of layers) {
        ctx.fillStyle = l;
        ctx.fillRect(0, 0, 1, 1);
      }
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const lum = (rgb: number[]) => {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const out: { text: string; ratio: number }[] = [];
    const els = [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))] as HTMLElement[];
    for (const el of els) {
      const own = Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent!.trim())
        .join(' ')
        .trim();
      if (!own) continue;
      const box = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!box.width || !box.height || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      // The avatar's initial is its own amber chip; its ink is #14329's AA.6,
      // asserted in site-wayfinding-14329.spec.ts.
      if (el.closest('.user-avatar')) continue;
      const layers: string[] = [];
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor;
        layers.unshift(bg);
        const a = getComputedStyle(n).backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [];
        const opaque = bg.startsWith('rgb(') || (bg.startsWith('rgba(') && a[3] === 1);
        if (opaque) break;
      }
      const ground = paint(layers);
      const ink = paint([...layers, cs.color]);
      const [hi, lo] = [lum(ink), lum(ground)].sort((x, y) => y - x);
      out.push({ text: own.slice(0, 40), ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100 });
    }
    return out;
  });
}

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`AG.1 at ${width} ${theme}`, () => {
      test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

      for (const s of SURFACES) {
        test(`${s.name} is the house card`, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          await s.open(page);
          await page.goto(s.path);
          await dismissMobileSidebarIfPresent(page);

          const cards = page.locator(s.card);
          await expect(cards.first()).toBeVisible();
          const fill = await token(page, '--surface-card');
          const amber = await token(page, '--border-card');
          const headingInk = await token(page, '--text-heading-card', 'color');

          for (const card of await cards.all()) {
            const look = await card.evaluate((el) => {
              const cs = getComputedStyle(el);
              return { fill: cs.backgroundColor, border: cs.borderTopColor, width: cs.borderTopWidth };
            });
            expect(look, 'the card fill and its amber border').toEqual({ fill, border: amber, width: '2px' });
            const low = (await inkContrasts(card)).filter((c) => c.ratio < 4.5);
            expect(low, 'every line of text in the card reaches 4.5:1').toEqual([]);
          }
          if (s.heading) {
            for (const h of await page.locator(s.heading).all()) {
              await expect(h).toHaveCSS('color', headingInk);
            }
          }
        });
      }
    });
  }
}
