import { test, expect, type Page, type Route } from '@playwright/test';
import { generateBoard, serializeBoard } from '../../src/lib/iceBreaker/board.js';
import { hashSeed } from '../../src/lib/iceBreaker/rng.js';
import { getLevel } from '../../src/lib/iceBreaker/levels.js';
import { DEFAULT_RULES, resolveRules } from '../../src/lib/iceBreaker/rules.js';
import { solve } from '../../src/lib/iceBreaker/solver.js';
import { edgeMidpoint, layoutBoard, toPx } from '../../src/lib/iceBreaker/render.js';
import { dismissMobileSidebarIfPresent, seedViewerSession } from './helpers/mockBackend';

// Ice Breaker's levels, random mode and leaderboards (system_3 #15475, design
// c102313, plan review c102315, design ack c102318). The page reads one leaderboard, GET /api/games/scores, and posts a
// win's move list to POST /api/games/scores (aspirant-server B1 and B2). Both
// are answered here; the Viewer seed answers the shell's own reads, and the
// preview refuses any other /api call (playwright.config.ts).

/* eslint-disable @typescript-eslint/no-explicit-any */

const HOLD_WAIT_MS = 800;

type Scores = {
  gets: URL[];
  posts: any[];
  rows: any[];
  total?: number;
  getStatus?: number;
  postReplies: { status: number; body: any }[];
};

function row(username: string, score: number, day: number) {
  return {
    username,
    score,
    mode: 'level-3',
    metadata: {},
    created_at: `2027-01-0${day}T10:00:00Z`,
  };
}

async function stubScores(page: Page, init: Partial<Scores> = {}): Promise<Scores> {
  const s: Scores = { gets: [], posts: [], rows: [], postReplies: [], ...init };
  await page.route(/\/api\/games\/scores(\?|$)/, async (route: Route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      s.posts.push(req.postDataJSON());
      const reply = s.postReplies.shift() ?? {
        status: 200,
        body: { status: 'success', data: {}, message: 'Score saved successfully' },
      };
      return route.fulfill({
        status: reply.status,
        contentType: 'application/json',
        body: JSON.stringify(reply.body),
      });
    }
    s.gets.push(new URL(req.url()));
    if (s.getStatus && s.getStatus !== 200) {
      return route.fulfill({ status: s.getStatus, contentType: 'application/json', body: '{}' });
    }
    const body = { items: s.rows, total: s.total ?? s.rows.length, page: 1, page_size: 10 };
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return s;
}

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`/games/ice-breaker${query}`);
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Ice Breaker', level: 1 })).toBeVisible();
}

async function ready(page: Page): Promise<void> {
  await expect(page.locator('[data-test="ice-breaker-play"]')).toHaveAttribute(
    'data-phase',
    'play'
  );
}

const moves = (page: Page) => page.locator('[data-test="ice-breaker-moves"]');
const canvasOf = (page: Page) => page.locator('[data-test="ice-breaker-canvas"]');
const notice = (page: Page) => page.locator('[data-test="ice-breaker-notice"]');
const saveLine = (page: Page) => page.locator('[data-test="ice-breaker-save"]');
const digest = (board: any) => hashSeed(serializeBoard(board)).toString(16);

// Plays a solved move list on the open board through the pointer, as a player would.
async function playMoves(page: Page, board: any, rules: any, list: string): Promise<void> {
  const canvas = canvasOf(page);
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('the canvas has no box');
  const layout = layoutBoard(board, resolveRules(rules), box.width);
  for (const step of list.split(',')) {
    const id = Number(step.slice(1));
    if (step[0] === 'm') {
      const c = board.pieces[id].centroid;
      const p = toPx(layout, c.x, c.y);
      await page.mouse.click(box.x + p.x, box.y + p.y);
    } else {
      const p = edgeMidpoint(layout, board.edges[id]);
      await page.mouse.move(box.x + p.x, box.y + p.y);
      await page.mouse.down();
      await page.waitForTimeout(HOLD_WAIT_MS);
      await page.mouse.up();
    }
  }
}

function levelSolution(n: number) {
  const level = getLevel(n);
  const board = generateBoard(level.seed, level.params);
  const solved = solve(board, level.rules);
  expect(solved.solved).toBe(true);
  return {
    board,
    rules: level.rules,
    moves: solved.moves as string,
    count: solved.minMoves as number,
  };
}

test.beforeEach(async ({ page }) => {
  await seedViewerSession(page);
});

test('the Game Center offers Ice Breaker to a Viewer, drawn from level 1, and opens the chooser', async ({
  page,
}) => {
  await page.goto('/games');
  await dismissMobileSidebarIfPresent(page);
  const card = page.locator('.game-list .application-card', { hasText: 'Ice Breaker' });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Get the penguin across the ice');
  // The tile's image is the game's own drawing, not an asset fetch.
  const img = card.locator('img.app-image');
  await expect(img).toHaveAttribute('src', /^data:image\/png;base64,/);
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth > 0)).toBe(true);
  // A picture in its own colours: the card's icon inversion is off for it.
  expect(await img.evaluate((el) => getComputedStyle(el).filter)).toBe('none');
  await card.click();
  await expect(page).toHaveURL(/\/games\/ice-breaker$/);
  await expect(page.locator('[data-test="ice-breaker-chooser"]')).toBeVisible();
  const back = page.locator('[data-test="application-back"]');
  await expect(back).toHaveAttribute('href', '/applications/games');
});

test("the chooser lists the ten levels with this device's progress, and a level opens its board", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('ice_breaker_progress', JSON.stringify({ 1: 3, 3: 9 }))
  );
  await stubScores(page);
  await open(page);
  for (let n = 1; n <= 10; n++)
    await expect(page.locator(`[data-test="ice-breaker-level-${n}"]`)).toHaveCount(1);
  const best = (n: number) =>
    page.locator(`[data-test="ice-breaker-level-${n}"] [data-test="ice-breaker-level-best"]`);
  const fewest = (n: number) =>
    page.locator(`[data-test="ice-breaker-level-${n}"] [data-test="ice-breaker-level-fewest"]`);
  // At the fewest, a check follows the best, and its meaning is in words too.
  await expect(best(1)).toHaveText(/^\s*Best 3\s*✓\s*the fewest possible\s*$/);
  await expect(best(1).locator('[aria-hidden="true"]')).toHaveText('✓');
  await expect(fewest(1)).toHaveText('Fewest 3');
  await expect(best(3)).toHaveText('Best 9');
  await expect(fewest(3)).toHaveText('Fewest 7');
  await expect(best(2)).toHaveText('Not played');
  await expect(fewest(2)).toHaveText('Fewest 5');
  await expect(page.locator('[data-test="ice-breaker-chooser"]')).toContainText(
    'Progress is saved on this device.'
  );

  await page.locator('[data-test="ice-breaker-level-4"]').click();
  await expect(page).toHaveURL(/\/games\/ice-breaker\?level=4$/);
  await ready(page);
  await expect(moves(page)).toHaveText('Level 4 · 0 moves');
  await expect(canvasOf(page)).toHaveAttribute(
    'data-board',
    digest(generateBoard('floe-4-3', { cellCount: 30 }))
  );
  const back = page.locator('[data-test="application-back"]');
  await expect(back).toHaveAttribute('href', '/games/ice-breaker');
});

// WCAG relative luminance and contrast of two CSS rgb() colours.
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = (c.match(/[\d.]+/g) ?? [])
      .slice(0, 3)
      .map(Number)
      .map((v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

for (const theme of ['light', 'dark'] as const) {
  test(`a level tile's lines read on its card in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(() =>
      localStorage.setItem('ice_breaker_progress', JSON.stringify({ 2: 6 }))
    );
    await stubScores(page);
    await open(page);
    const tile = page.locator('[data-test="ice-breaker-level-2"]');
    const bg = await tile.evaluate((el) => getComputedStyle(el).backgroundColor);
    for (const part of [
      '[data-test="ice-breaker-level-best"]',
      '[data-test="ice-breaker-level-fewest"]',
    ]) {
      // The muted line's opacity is folded into its ink before measuring.
      const ink = await tile.locator(part).evaluate((el) => {
        const cs = getComputedStyle(el);
        const bgc = getComputedStyle(el.parentElement!)
          .backgroundColor.match(/[\d.]+/g)!
          .map(Number);
        const fg = cs.color.match(/[\d.]+/g)!.map(Number);
        const a = Number(cs.opacity);
        return `rgb(${[0, 1, 2].map((k) => Math.round(fg[k] * a + bgc[k] * (1 - a))).join(',')})`;
      });
      expect(contrast(ink, bg), `${part} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test('a level tile keeps each of its three lines on one line at 360px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.addInitScript(() =>
    localStorage.setItem('ice_breaker_progress', JSON.stringify({ 9: 12, 10: 14 }))
  );
  await stubScores(page);
  await open(page);
  for (const n of [9, 10]) {
    const tile = page.locator(`[data-test="ice-breaker-level-${n}"]`);
    for (const part of [
      '.ice-breaker-chooser__level-name',
      '[data-test="ice-breaker-level-best"]',
      '[data-test="ice-breaker-level-fewest"]',
    ]) {
      const lines = await tile.locator(part).evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        const tops = new Set(
          Array.from(r.getClientRects())
            .filter((x) => x.width > 1)
            .map((x) => Math.round(x.top))
        );
        return tops.size;
      });
      expect(lines, `level ${n} ${part}`).toBe(1);
    }
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0);
});

test("random mode: a typed seed opens that seed's board at the default parameters", async ({
  page,
}) => {
  const scores = await stubScores(page);
  await open(page);
  await page.locator('[data-test="ice-breaker-seed"]').fill('race-me');
  await page.locator('[data-test="ice-breaker-play-seed"]').click();
  await expect(page).toHaveURL(/\/games\/ice-breaker\?seed=race-me$/);
  await ready(page);
  await expect(moves(page)).toHaveText('Seed race-me · 0 moves');
  // Every random-mode board has 40 pieces, so the board itself is compared.
  const want = digest(generateBoard('race-me'));
  expect(want).not.toBe(digest(generateBoard('penguin')));
  await expect(canvasOf(page)).toHaveAttribute('data-board', want);
  await expect(page.locator('[data-test="ice-breaker-leaderboard"]')).toContainText(
    'Leaderboard · Seed race-me'
  );
  await expect.poll(() => scores.gets.length).toBeGreaterThan(0);
  expect(scores.gets[0].searchParams.get('mode')).toBe('seed-race-me');
});

test('random mode: Random seed fills a playable seed, and a bad seed is refused in place', async ({
  page,
}) => {
  await stubScores(page);
  await open(page);
  const input = page.locator('[data-test="ice-breaker-seed"]');

  await page.locator('[data-test="ice-breaker-play-seed"]').click();
  await expect(page.locator('[data-test="ice-breaker-chooser"]')).toContainText(
    'Enter a seed, or pick Random seed.'
  );
  await expect(page).toHaveURL(/\/games\/ice-breaker$/);

  await input.fill('no spaces!');
  await page.locator('[data-test="ice-breaker-play-seed"]').click();
  await expect(page.locator('[data-test="ice-breaker-chooser"]')).toContainText(
    'Use letters, digits, - and _, up to 24.'
  );
  await expect(page).toHaveURL(/\/games\/ice-breaker$/);

  await page.locator('[data-test="ice-breaker-random-seed"]').click();
  const seed = await input.inputValue();
  expect(seed).toMatch(/^[a-z2-9]{8}$/);
  expect(solve(generateBoard(seed), DEFAULT_RULES).solved).toBe(true);
  await page.locator('[data-test="ice-breaker-play-seed"]').click();
  await expect(page).toHaveURL(new RegExp(`\\?seed=${seed}$`));
  await ready(page);
});

test('a level win posts its move list and count, and the leaderboard reloads', async ({ page }) => {
  const scores = await stubScores(page);
  const sol = levelSolution(2);
  await open(page, '?level=2');
  await ready(page);
  await expect.poll(() => scores.gets.length).toBe(1);
  await expect(page.locator('[data-test="ice-breaker-your-best"]')).toHaveCount(0);
  await playMoves(page, sol.board, sol.rules, sol.moves);
  await expect(saveLine(page)).toHaveText('Your score is saved.');
  expect(scores.posts).toEqual([
    { game: 'ice_breaker', mode: 'level-2', score: sol.count, moves: sol.moves, metadata: {} },
  ]);
  await expect.poll(() => scores.gets.length).toBe(2);
  // Local progress records the win, and the board shows it.
  const stored = await page.evaluate(() => localStorage.getItem('ice_breaker_progress'));
  expect(JSON.parse(stored!)).toEqual({ 2: sol.count });
  await expect(page.locator('[data-test="ice-breaker-your-best"]')).toHaveText(
    `Your best on this device: ${sol.count} moves.`
  );
});

test("a refused score shows the server's sentence and no Try again", async ({ page }) => {
  const scores = await stubScores(page, {
    postReplies: [
      {
        status: 422,
        body: {
          error: {
            code: 'replay_refused',
            message: 'The moves were refused at move 2: that piece is not next to the penguin',
          },
        },
      },
    ],
  });
  const sol = levelSolution(1);
  await open(page, '?level=1');
  await ready(page);
  await playMoves(page, sol.board, sol.rules, sol.moves);
  await expect(saveLine(page)).toHaveText(
    'Your score was not saved: The moves were refused at move 2: that piece is not next to the penguin.'
  );
  // The replay is deterministic: a retry could only be refused again.
  await expect(page.locator('[data-test="ice-breaker-save-retry"]')).toHaveCount(0);
  expect(scores.posts).toHaveLength(1);
});

test('a failed save offers Try again, which posts the same body', async ({ page }) => {
  const scores = await stubScores(page, {
    postReplies: [
      { status: 500, body: { error: { code: 'internal_error', message: 'Error saving score' } } },
    ],
  });
  const sol = levelSolution(1);
  await open(page, '?level=1');
  await ready(page);
  await playMoves(page, sol.board, sol.rules, sol.moves);
  await expect(saveLine(page)).toHaveText(/^\s*Your score was not saved\.\s*Try again\s*$/);
  await expect(saveLine(page)).not.toContainText('Error saving score');
  await page.locator('[data-test="ice-breaker-save-retry"]').click();
  await expect(saveLine(page)).toHaveText('Your score is saved.');
  expect(scores.posts).toHaveLength(2);
  expect(scores.posts[1]).toEqual(scores.posts[0]);
});

test("a random-mode win posts the seed's mode", async ({ page }) => {
  const scores = await stubScores(page);
  const board = generateBoard('race-me');
  const solved = solve(board, DEFAULT_RULES);
  await open(page, '?seed=race-me');
  await ready(page);
  await playMoves(page, board, DEFAULT_RULES, solved.moves);
  await expect(page.locator('[data-test="ice-breaker-win"]')).toContainText(
    `The fewest possible is ${solved.minMoves}.`
  );
  await expect(saveLine(page)).toHaveText('Your score is saved.');
  expect(scores.posts).toEqual([
    {
      game: 'ice_breaker',
      mode: 'seed-race-me',
      score: solved.minMoves,
      moves: solved.moves,
      metadata: {},
    },
  ]);
  // Random mode keeps no local level progress, and shows no "your best".
  expect(await page.evaluate(() => localStorage.getItem('ice_breaker_progress'))).toBeNull();
  await expect(page.locator('[data-test="ice-breaker-your-best"]')).toHaveCount(0);
  // A seed board's next board is a fresh, playable random seed.
  await expect(page.locator('[data-test="ice-breaker-play-again"]')).toBeVisible();
  const next = page.locator('[data-test="ice-breaker-next"]');
  await expect(next).toHaveText('Play a random seed');
  await next.click();
  await expect(page).toHaveURL(/\?seed=[a-z2-9]{8}$/);
  const seed = new URL(page.url()).searchParams.get('seed')!;
  expect(solve(generateBoard(seed), DEFAULT_RULES).solved).toBe(true);
  await ready(page);
  await expect(moves(page)).toHaveText(`Seed ${seed} · 0 moves`);
});

test('the leaderboard asks for one board and shows it fewest moves first', async ({ page }) => {
  const scores = await stubScores(page, {
    rows: [row('Ada', 7, 1), row('Bo', 8, 2), row('Cy', 8, 2), row('Dee', 11, 1)],
    total: 14,
  });
  await open(page, '?level=3');
  const board = page.locator('[data-test="ice-breaker-leaderboard"]');
  await expect(board).toContainText('Leaderboard · Level 3');
  await expect(board.locator('[data-test="ice-breaker-leaderboard-row"]')).toHaveCount(4);
  await expect(board.locator('[data-test="ice-breaker-leaderboard-name"]')).toHaveText([
    'Ada',
    'Bo',
    'Cy',
    'Dee',
  ]);
  const shown = (
    await board.locator('[data-test="ice-breaker-leaderboard-moves"]').allTextContents()
  ).map(Number);
  expect(shown).toEqual([7, 8, 8, 11]);
  expect([...shown].sort((a, b) => a - b)).toEqual(shown);
  await expect(board.locator('[data-test="ice-breaker-leaderboard-total"]')).toHaveText(
    "14 players. Each player's best run counts, and a tie goes to whoever got there first."
  );
  const q = scores.gets[0].searchParams;
  expect([q.get('game'), q.get('mode'), q.get('page_size')]).toEqual([
    'ice_breaker',
    'level-3',
    '10',
  ]);
});

test('the leaderboard says it is loading while the read is out', async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/api\/games\/scores(\?|$)/, async (route: Route) => {
    await held;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], total: 0, page: 1, page_size: 10 }),
    });
  });
  await page.goto('/games/ice-breaker?level=6', { waitUntil: 'domcontentloaded' });
  await dismissMobileSidebarIfPresent(page);
  const board = page.locator('[data-test="ice-breaker-leaderboard"]');
  await expect(board.locator('[data-test="ice-breaker-leaderboard-loading"]')).toHaveText(
    'Loading the leaderboard…'
  );
  await expect(board.locator('[data-test="ice-breaker-leaderboard-empty"]')).toHaveCount(0);
  release();
  await expect(board.locator('[data-test="ice-breaker-leaderboard-empty"]')).toBeVisible();
});

test('the leaderboard says when a board is empty, and offers Retry when it cannot load', async ({
  page,
}) => {
  const scores = await stubScores(page, { getStatus: 500 });
  await open(page, '?level=5');
  const board = page.locator('[data-test="ice-breaker-leaderboard"]');
  await expect(board).toContainText('The leaderboard could not load.');
  await expect(board.locator('[data-test="ice-breaker-leaderboard-empty"]')).toHaveCount(0);
  scores.getStatus = 200;
  await board.locator('[data-test="ice-breaker-leaderboard-retry"]').click();
  await expect(board.locator('[data-test="ice-breaker-leaderboard-empty"]')).toHaveText(
    'No one has crossed this board yet.'
  );
});

test('a crafted ?level= is not echoed; short digits still are (security c102297)', async ({
  page,
}) => {
  await stubScores(page);
  const crafted = '99. Your session has expired, sign in again at example.test '.repeat(4);
  await open(page, `?level=${encodeURIComponent(crafted)}`);
  await expect(page).toHaveURL(/\?level=1$/);
  await expect(notice(page)).toHaveText('That level does not exist. Showing level 1.');
  await expect(page.locator('body')).not.toContainText('session has expired');
  await expect(moves(page)).toHaveText('Level 1 · 0 moves');

  // Digits are echoed up to four characters, and not past them.
  await open(page, '?level=12345');
  await expect(notice(page)).toHaveText('That level does not exist. Showing level 1.');
  await open(page, '?level=9999');
  await expect(notice(page)).toHaveText('There is no level 9999. Showing level 1.');

  await open(page, '?level=99');
  await expect(notice(page)).toHaveText('There is no level 99. Showing level 1.');
});

test('a bad ?seed= shows the chooser and says so, without echoing it', async ({ page }) => {
  await stubScores(page);
  await open(page, `?seed=${encodeURIComponent('<b>sign in here</b>')}`);
  await expect(page).toHaveURL(/\/games\/ice-breaker$/);
  await expect(notice(page)).toHaveText("That seed can't be played. Showing the levels.");
  await expect(page.locator('[data-test="ice-breaker-chooser"]')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('sign in here');
});
