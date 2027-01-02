import { test, expect, type Page } from '@playwright/test';
import { generateBoard } from '../../src/lib/iceBreaker/board.js';
import {
  createGame,
  prepareRound,
  resolveRules,
  stability,
} from '../../src/lib/iceBreaker/rules.js';
import { solve } from '../../src/lib/iceBreaker/solver.js';
import { getLevel } from '../../src/lib/iceBreaker/levels.js';
import {
  ARROWS,
  edgeMidpoint,
  layoutBoard,
  pieceInDirection,
  toPx,
} from '../../src/lib/iceBreaker/render.js';
import { dismissMobileSidebarIfPresent, seedViewerSession } from './helpers/mockBackend';

// The Ice Breaker play view (system_3 #15474; plan c102066, revised c102092
// after design ack c102078 and plan review c102079). The Viewer seed answers
// the shell's profile read. The board's leaderboard read and a win's score
// post (#15475) are left to the preview, which refuses them with a local 503
// (playwright.config.ts); ice-breaker-modes.spec.ts answers and checks them.
//
// Each board is deterministic from its level, so the spec builds the same
// board node-side and finds a piece's or a crack's pixel through render.js's
// layout. Expected colours come from the design's literals below, never from
// the renderer's own colour function.
//
// Playwright has no touch long-press, so holds are driven by mouse pointer
// events on both projects; the touch path (touch-action: none, no context
// menu) is checked by hand in the §3.90 pass.

/* eslint-disable @typescript-eslint/no-explicit-any */

const WHITE = [255, 255, 255];
const RAMP_BOTTOM = [0x1c, 0x4f, 0x8f]; // stability 0
const RAMP_TOP = [0x6a, 0x96, 0xcf]; // stability just under 1
const WATER = [0x0b, 0x25, 0x40];
const BEAK = [0xf2, 0x9b, 0x1d]; // the penguin's centre
const HOLD_WAIT_MS = 800;

function expectedFill(s: number): number[] {
  if (s >= 1) return WHITE;
  return RAMP_BOTTOM.map((c, k) => Math.round(c + (RAMP_TOP[k] - c) * s));
}

function near(got: number[], want: number[], tol = 2): boolean {
  return got.every((v, k) => Math.abs(v - want[k]) <= tol);
}

async function openLevel(page: Page, n: number | string): Promise<void> {
  await seedViewerSession(page);
  await page.goto(`/games/ice-breaker?level=${n}`);
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Ice Breaker', level: 1 })).toBeVisible();
  // The opening animation ends before the board takes input.
  await expect(page.locator('[data-test="ice-breaker-play"]')).toHaveAttribute(
    'data-phase',
    'play'
  );
}

function levelBoard(n: number): { board: any; rules: any } {
  const level = getLevel(n);
  return { board: generateBoard(level.seed, level.params), rules: level.rules };
}

async function geometry(page: Page, n: number) {
  const { board, rules } = levelBoard(n);
  const canvas = page.locator('[data-test="ice-breaker-canvas"]');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('the canvas has no box');
  const layout = layoutBoard(board, resolveRules(rules), box.width);
  const dpr = await canvas.evaluate(
    (c: HTMLCanvasElement) => c.width / c.getBoundingClientRect().width
  );
  const piece = (id: number) => {
    const c = board.pieces[id].centroid;
    const p = toPx(layout, c.x, c.y);
    return { x: box.x + p.x, y: box.y + p.y, local: p };
  };
  const crack = (id: number) => {
    const p = edgeMidpoint(layout, board.edges[id]);
    return { x: box.x + p.x, y: box.y + p.y, local: p };
  };
  return { board, rules, layout, dpr, piece, crack };
}

async function pixel(
  page: Page,
  at: { local: { x: number; y: number } },
  dpr: number
): Promise<number[]> {
  return page
    .locator('[data-test="ice-breaker-canvas"]')
    .evaluate(
      (c: HTMLCanvasElement, p: { x: number; y: number }) =>
        Array.from(c.getContext('2d')!.getImageData(p.x, p.y, 1, 1).data.slice(0, 3)),
      { x: Math.round(at.local.x * dpr), y: Math.round(at.local.y * dpr) }
    );
}

async function tap(page: Page, p: { x: number; y: number }): Promise<void> {
  await page.mouse.click(p.x, p.y);
}

async function hold(page: Page, p: { x: number; y: number }, ms = HOLD_WAIT_MS): Promise<void> {
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

const moves = (page: Page) => page.locator('[data-test="ice-breaker-moves"]');
const status = (page: Page) => page.locator('[data-test="ice-breaker-status"]');
const canvasOf = (page: Page) => page.locator('[data-test="ice-breaker-canvas"]');

test('a seeded level draws each of its pieces in its own fill', async ({ page }) => {
  await openLevel(page, 2);
  await expect(canvasOf(page)).toHaveAttribute(
    'aria-label',
    /^Ice floe of 18 pieces\. The penguin is on the start bank\./
  );
  await expect(moves(page)).toHaveText('Level 2 · 0 moves');
  // A second construction: every centroid is drawn ice, in its piece's fill.
  const g = await geometry(page, 2);
  const game = createGame(g.board, g.rules);
  expect(g.board.pieces).toHaveLength(18);
  for (const p of g.board.pieces) {
    const got = await pixel(page, g.piece(p.id), g.dpr);
    expect(near(got, WATER, 8), `piece ${p.id} reads water: ${got}`).toBe(false);
    const want = expectedFill(stability(game.round, game.label, p.id));
    expect(near(got, want), `piece ${p.id}: ${got} vs ${want}`).toBe(true);
  }
});

test('holding ice is white; ice that sinks ramps blue, up to its top just under support', async ({
  page,
}) => {
  await openLevel(page, 3);
  const g = await geometry(page, 3);
  const game = createGame(g.board, g.rules);
  // Level 3's start bank (levels.js): piece 19 holds; piece 2 is at 0.37 of
  // the threshold and piece 8 at 0.954, both sinking.
  expect(stability(game.round, game.label, 19)).toBe(1);
  expect(await pixel(page, g.piece(19), g.dpr)).toEqual(WHITE);
  for (const id of [2, 8]) {
    const s = stability(game.round, game.label, id);
    expect(s).toBeLessThan(1);
    const got = await pixel(page, g.piece(id), g.dpr);
    expect(near(got, expectedFill(s)), `piece ${id} at ${s}: ${got}`).toBe(true);
    expect(near(got, WHITE, 40), `piece ${id} must not read as white`).toBe(false);
  }
});

test('a tap on a supported piece next to the penguin moves it there', async ({ page }) => {
  await openLevel(page, 3);
  const g = await geometry(page, 3);
  await tap(page, g.piece(19));
  await expect(moves(page)).toHaveText('Level 3 · 1 move');
  await expect(canvasOf(page)).toHaveAttribute('aria-label', /The penguin is on the ice\./);
  expect(near(await pixel(page, g.piece(19), g.dpr), BEAK, 6)).toBe(true);
});

test('a tap far from any piece a step away changes nothing', async ({ page }) => {
  await openLevel(page, 3);
  const g = await geometry(page, 3);
  const round = prepareRound(g.board, g.rules);
  // The goal-side piece is nowhere near the start bank.
  const far = round.goal[0];
  expect(round.isStart[far]).toBe(0);
  await tap(page, g.piece(far));
  await expect(status(page)).toHaveText('That piece is not next to the penguin.');
  await expect(moves(page)).toHaveText('Level 3 · 0 moves');
});

test('a sink after moves restarts the level: no moves, the penguin on the bank, the crack back', async ({
  page,
}) => {
  await openLevel(page, 3);
  const g = await geometry(page, 3);
  const crackBefore = await pixel(page, g.crack(31), g.dpr);
  await tap(page, g.piece(19));
  await expect(moves(page)).toHaveText('Level 3 · 1 move');
  // Crack 31 joins 9 (0.893) and 10 (0.835): together they hold (the chime).
  await hold(page, g.crack(31));
  await expect(moves(page)).toHaveText('Level 3 · 2 moves');
  await expect(status(page)).toHaveText('Mended a crack. That ice now holds the penguin. 2 moves.');
  const crackMended = await pixel(page, g.crack(31), g.dpr);
  expect(crackMended).not.toEqual(crackBefore);
  // Piece 8 (0.954) is next to 19 and does not hold.
  await tap(page, g.piece(8));
  await expect(status(page)).toHaveText('The penguin sank. The level starts again.');
  await expect(moves(page)).toHaveText('Level 3 · 0 moves');
  await expect(canvasOf(page)).toHaveAttribute('aria-label', /The penguin is on the start bank\./);
  expect(await pixel(page, g.crack(31), g.dpr)).toEqual(crackBefore);
});

test('holding a crack mends it as a move; a short press does not', async ({ page }) => {
  await openLevel(page, 2);
  const g = await geometry(page, 2);
  const round = prepareRound(g.board, g.rules);
  // A short press on a crack between two pieces far from the start bank is a
  // tap that reaches nothing: nothing is mended or counted.
  const inner = g.board.edges.find(
    (e: any) =>
      !round.isStart[e.a] &&
      !round.isStart[e.b] &&
      !round.start.some(
        (s: number) =>
          g.board.pieces[s].neighbours.includes(e.a) || g.board.pieces[s].neighbours.includes(e.b)
      )
  );
  await hold(page, g.crack(inner.id), 100);
  await expect(status(page)).toHaveText('That piece is not next to the penguin.');
  await expect(moves(page)).toHaveText('Level 2 · 0 moves');
  // Edge 15 is the mend in level 2's optimal path (m0,e15,m15,m4,m12).
  await hold(page, g.crack(15));
  await expect(moves(page)).toHaveText('Level 2 · 1 move');
  await expect(status(page)).toHaveText(/^Mended a crack\./);
});

test("the solver's path wins; the win states the count and the fewest, and offers the next level", async ({
  page,
}) => {
  await openLevel(page, 2);
  const g = await geometry(page, 2);
  const solved = solve(g.board, g.rules);
  expect(solved.solved).toBe(true);
  const steps = solved.moves.split(',');
  expect(steps.some((s: string) => s.startsWith('e'))).toBe(true);
  for (const [i, step] of steps.entries()) {
    const id = Number(step.slice(1));
    if (step[0] === 'm') await tap(page, g.piece(id));
    else await hold(page, g.crack(id));
    const n = i + 1;
    if (n < steps.length)
      await expect(moves(page)).toHaveText(`Level 2 · ${n} move${n === 1 ? '' : 's'}`);
  }
  const win = page.locator('[data-test="ice-breaker-win"]');
  await expect(win).toContainText(
    `You reached the far bank in ${steps.length} moves. The fewest possible is 5.`
  );
  await expect(page.locator('[data-test="ice-breaker-play"]')).toHaveAttribute('data-phase', 'won');
  await page.locator('[data-test="ice-breaker-next"]').click();
  await expect(page).toHaveURL(/level=3/);
  await expect(moves(page)).toHaveText('Level 3 · 0 moves');
  await expect(win).toHaveCount(0);
});

test('level 10 offers only Play again', async ({ page }) => {
  await openLevel(page, 10);
  const g = await geometry(page, 10);
  const solved = solve(g.board, g.rules);
  for (const step of solved.moves.split(',')) {
    const id = Number(step.slice(1));
    if (step[0] === 'm') await tap(page, g.piece(id));
    else await hold(page, g.crack(id));
  }
  await expect(page.locator('[data-test="ice-breaker-win"]')).toBeVisible();
  await expect(page.locator('[data-test="ice-breaker-next"]')).toHaveCount(0);
  await page.locator('[data-test="ice-breaker-play-again"]').click();
  await expect(moves(page)).toHaveText('Level 10 · 0 moves');
});

// The arrow keys to walk the cursor from one piece to another, found with the
// view's own direction rule.
function keysTo(g: any, from: number, to: number): string[] {
  const prev = new Map<number, [number, string]>([[from, [-1, '']]]);
  const queue = [from];
  while (queue.length) {
    const at = queue.shift()!;
    if (at === to) break;
    for (const key of Object.keys(ARROWS)) {
      const next = pieceInDirection(g.layout, g.board, at, key);
      if (next >= 0 && !prev.has(next)) {
        prev.set(next, [at, key]);
        queue.push(next);
      }
    }
  }
  if (!prev.has(to)) throw new Error(`no arrow path from ${from} to ${to}`);
  const keys: string[] = [];
  for (let at = to; at !== from; at = prev.get(at)![0]) keys.unshift(prev.get(at)![1]);
  return keys;
}

test('the keyboard plays level 1 to a win', async ({ page }) => {
  await openLevel(page, 1);
  const g = await geometry(page, 1);
  const round = prepareRound(g.board, g.rules);
  await canvasOf(page).focus();
  let cursor = Math.min(...round.start);
  await expect(status(page)).toHaveText(/^Next to the penguin, (holds|sinks)\.$/);
  const steps = solve(g.board, g.rules).moves.split(',');
  expect(steps.every((s: string) => s.startsWith('m'))).toBe(true);
  for (const step of steps) {
    const target = Number(step.slice(1));
    const keys = keysTo(g, cursor, target);
    for (const key of keys) await page.keyboard.press(key);
    cursor = target;
    if (keys.length) await expect(status(page)).toHaveText('Next to the penguin, holds.');
    await page.keyboard.press('Enter');
  }
  await expect(page.locator('[data-test="ice-breaker-win"]')).toContainText(
    'You reached the far bank in 3 moves.'
  );
});

test('the keyboard mends a crack in mend mode', async ({ page }) => {
  await openLevel(page, 2);
  const g = await geometry(page, 2);
  const round = prepareRound(g.board, g.rules);
  await canvasOf(page).focus();
  const edge = g.board.edges[15];
  for (const key of keysTo(g, Math.min(...round.start), edge.a)) await page.keyboard.press(key);
  const cracks = g.board.edges
    .filter((e: any) => e.a === edge.a || e.b === edge.a)
    .map((e: any) => e.id);
  await page.keyboard.press('m');
  await expect(status(page)).toHaveText(new RegExp(`^Mend: crack 1 of ${cracks.length}\\.`));
  for (let i = 0; i < cracks.indexOf(15); i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(moves(page)).toHaveText('Level 2 · 1 move');
  await expect(status(page)).toHaveText(/^Mended a crack\./);
});

test('a level that does not exist is replaced with level 1, and the page says so', async ({
  page,
}) => {
  await openLevel(page, 99);
  await expect(page).toHaveURL(/level=1(&|$)/);
  await expect(page.locator('[data-test="ice-breaker-notice"]')).toHaveText(
    'There is no level 99. Showing level 1.'
  );
  await expect(moves(page)).toHaveText('Level 1 · 0 moves');
  await expect(canvasOf(page)).toHaveAttribute('data-pieces', '12');
});

test.describe('motion', () => {
  async function recordPhases(page: Page): Promise<void> {
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as any).__iceBreakerPhases = seen;
      new MutationObserver(() => {
        const p = document
          .querySelector('[data-test="ice-breaker-play"]')
          ?.getAttribute('data-phase');
        if (p && seen[seen.length - 1] !== p) seen.push(p);
      }).observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-phase'],
      });
    });
  }

  const phasesSeen = (page: Page) => page.evaluate(() => (window as any).__iceBreakerPhases ?? []);

  test('the opening animation runs before play', async ({ page }) => {
    await recordPhases(page);
    await openLevel(page, 1);
    expect(await phasesSeen(page)).toEqual(['opening', 'play']);
  });

  test('under reduced motion the board is in play from its first frame', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await recordPhases(page);
    await openLevel(page, 1);
    expect(await phasesSeen(page)).toEqual(['play']);
  });
});
