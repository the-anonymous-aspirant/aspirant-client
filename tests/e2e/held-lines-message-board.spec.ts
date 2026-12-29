import { test, expect, type Page, type Route } from '@playwright/test';

import { seedTrustedSession, seedViewerSession } from './helpers/mockBackend';

/**
 * UX walk 2026-12-29, AG:2 and AM:2 (system_3 #15179).
 *
 * AG:2: a held primary names what enables it, directly beneath it (§3.114
 * Decision 3). The SQL quiz's "Next" and Constellations' "Save name" were the
 * two held primaries in the walk's scope without that line. Each line sits on a
 * card that is dark in both themes, so each is also measured for AA against the
 * card as rendered.
 *
 * AM:2: the message board is headed by its tool's name, as its hub tile is
 * ("Message Board"), so the tab title (#694: every page is titled by its h1)
 * says what the page is. "Anything to say?" stays as the lede.
 */

const WIDTHS = [390, 1440];
const THEMES = ['light', 'dark'] as const;

async function setUp(page: Page, width: number, theme: 'light' | 'dark') {
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
}

// Contrast of an element's text against what is painted behind it, compositing
// translucent layers down to the first opaque one.
async function ratio(page: Page, selector: string) {
  return page.locator(selector).evaluate((el) => {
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

async function mockConstellations(page: Page, savedName: string) {
  const profile = { game_username: savedName, avatar_url: '' };
  await page.route(/\/api\//, (route: Route) => route.fulfill({ status: 204, body: '' }));
  await page.route('**/api/constellations/profile', async (route: Route) => {
    if (route.request().method() === 'PUT') {
      profile.game_username = (
        route.request().postDataJSON() as { game_username: string }
      ).game_username;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(profile),
    });
  });
}

async function mockBoard(page: Page) {
  await page.route(/\/api\//, (route: Route) => route.fulfill({ status: 204, body: '' }));
  await page.route(/\/api\/data_models\/users(\?|$)/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [{ ID: 7, username: 'crew7', display_name: 'Crew Seven', avatar_url: '' }],
      }),
    })
  );
  await page.route(/\/api\/data_models\/message(\?|$)/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [{ SenderID: 7, Content: 'Invented hello', SentAt: '2026-12-01T10:00:00Z' }],
      }),
    })
  );
}

test.describe('#15179 AG:2 and AM:2', () => {
  test.skip(({ isMobile }) => isMobile, 'sets its own widths');

  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      test(`SQL quiz: held Next names what enables it, ${width} ${theme}`, async ({ page }) => {
        await seedViewerSession(page);
        await setUp(page, width, theme);
        await page.goto('/quizzes/sql');
        const next = page.getByRole('button', { name: 'Next' });
        const note = page.locator('[data-test="sql-next-needs"]');
        await expect(next).toBeDisabled();
        await expect(note).toHaveText('Choose an answer to go on.');
        // Directly beneath the control: just below it, centred under it as the
        // button is centred on the card.
        const [b, n] = [await next.boundingBox(), await note.boundingBox()];
        expect(n!.y).toBeGreaterThanOrEqual(b!.y + b!.height);
        expect(n!.y - (b!.y + b!.height)).toBeLessThan(16);
        const nText = await note.evaluate((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          const box = r.getBoundingClientRect();
          return box.x + box.width / 2;
        });
        expect(Math.abs(nText - (b!.x + b!.width / 2))).toBeLessThan(2);
        expect(await ratio(page, '[data-test="sql-next-needs"]')).toBeGreaterThanOrEqual(4.5);

        await page.locator('.option input[type=radio]').first().check();
        await expect(next).toBeEnabled();
        await expect(note).toHaveCount(0);
      });

      test(`Constellations: held Save name names what enables it, ${width} ${theme}`, async ({
        page,
      }) => {
        await seedTrustedSession(page);
        await mockConstellations(page, '');
        await setUp(page, width, theme);
        await page.goto('/applications/constellations');
        const save = page.getByTestId('save-username');
        const hint = page.getByTestId('save-username-needs');
        await expect(save).toBeDisabled();
        await expect(hint).toHaveText('Type a game username to save it.');
        const [b, h] = [await save.boundingBox(), await hint.boundingBox()];
        expect(h!.y).toBeGreaterThanOrEqual(b!.y + b!.height);
        expect(await ratio(page, '[data-testid="save-username-needs"]')).toBeGreaterThanOrEqual(
          4.5
        );

        await page.getByTestId('game-username').fill('Invented Ines');
        await expect(save).toBeEnabled();
        await expect(hint).toHaveCount(0);

        // Saved: the notice says so, and the hint stays away until it clears.
        await save.click();
        await expect(page.locator('.constellations-notice')).toHaveText('Game username saved.');
        await expect(hint).toHaveCount(0);
      });

      test(`Message board: h1 and title name the tool, ${width} ${theme}`, async ({ page }) => {
        await seedTrustedSession(page);
        await mockBoard(page);
        await setUp(page, width, theme);
        await page.goto('/member/shared/message-board');
        await expect(page.locator('h1')).toHaveText('Message Board');
        await expect(page).toHaveTitle(/^Message Board · /);
        await expect(page.locator('.messageboard-header .page-subtitle')).toHaveText(
          'Anything to say?'
        );
      });
    }
  }

  test('Constellations: a saved, unchanged name says it is saved', async ({ page }) => {
    await seedTrustedSession(page);
    await mockConstellations(page, 'Invented Ines');
    await setUp(page, 390, 'light');
    await page.goto('/applications/constellations');
    await expect(page.getByTestId('save-username')).toBeDisabled();
    await expect(page.getByTestId('save-username-needs')).toHaveText(
      'This name is saved. Change it to save another.'
    );
  });

  test('Member hub: the Message Board tile and the page agree', async ({ page }) => {
    await seedTrustedSession(page);
    await mockBoard(page);
    await setUp(page, 1440, 'light');
    await page.goto('/member');
    await expect(page.getByText('Message Board', { exact: true }).first()).toBeVisible();
  });
});
