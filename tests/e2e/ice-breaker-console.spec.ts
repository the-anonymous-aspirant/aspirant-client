import { test, expect, type Page, type Request } from '@playwright/test';
import { generateBoard, serializeBoard } from '../../src/lib/iceBreaker/board.js';
import { hashSeed } from '../../src/lib/iceBreaker/rng.js';
import { PARAM_BOUNDS } from '../../src/lib/iceBreaker/shatter.js';
import { BANK, DEFAULT_RULES, RULE_BOUNDS, canStep, createGame, move, mend, resolveRules, supports } from '../../src/lib/iceBreaker/rules.js';
import { solve } from '../../src/lib/iceBreaker/solver.js';
import { edgeMidpoint, layoutBoard, toPx } from '../../src/lib/iceBreaker/render.js';
import { SOLVER_COUNT_FROM_S, boundHint, engineRefusal, solverWords } from '../../src/lib/iceBreaker/console.js';
import { SEED_MAX_LENGTH, SEED_PATTERN } from '../../src/lib/iceBreaker/modes.js';
import {
  dismissMobileSidebarIfPresent,
  seedAdminSession,
  seedTrustedSession,
  seedViewerSession,
} from './helpers/mockBackend';

// The Ice Breaker admin console (system_3 #15476; plan c102596, plan review
// c102607/c102608, security c102603, answers c102609; design §3.204). The
// console makes no request of its own: any request to /api/games/scores fails
// the test, and the preview refuses every other unstubbed /api call
// (playwright.config.ts). The admin seed answers the shell's own reads.

/* eslint-disable @typescript-eslint/no-explicit-any */

const HOLD_WAIT_MS = 800;
const SEED = 'frost-42';

const digest = (board: any) => hashSeed(serializeBoard(board)).toString(16);
const canvasOf = (page: Page) => page.locator('[data-test="ice-breaker-canvas"]');
const moves = (page: Page) => page.locator('[data-test="ice-breaker-moves"]');
const count = (page: Page) => page.locator('[data-test="console-count"]');
const solverLine = (page: Page) => page.locator('[data-test="round-solver"]');
const notices = (page: Page) => page.locator('[data-test="console-notice"]');
// AspInput puts its attributes on the inner <input>; its hint and error sit
// in the .field around it.
const field = (page: Page, name: string) => page.locator(`input[data-test="round-field-${name}"]`);
const fieldRoot = (page: Page, name: string) => page.locator('.field', { has: field(page, name) });
const commandItems = (page: Page) => page.locator('[data-test="round-commands"] li');
// A solve in progress: "Solving…", and from 3 s its count (a loaded box can
// take that long to settle the page, so a test may never see the bare word).
const SOLVING = /^Solving…( \d+s)?$/;

// Stands in for the solver's Worker: it never replies, and `__workers` counts the live ones.
async function stubSilentWorker(page: Page) {
  await page.addInitScript(() => {
    (window as any).__workers = 0;
    (window as any).Worker = class {
      onmessage: unknown = null;
      constructor() {
        (window as any).__workers += 1;
      }
      postMessage() {}
      terminate() {
        (window as any).__workers -= 1;
      }
    };
  });
}

// Every score request is recorded and refused: the console must never post.
async function forbidScores(page: Page): Promise<Request[]> {
  const seen: Request[] = [];
  await page.route(/\/api\/games\/scores(\?|$)/, (route) => {
    seen.push(route.request());
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
  });
  return seen;
}

async function openConsole(page: Page, query = `?seed=${SEED}`): Promise<void> {
  await page.goto(`/games/ice-breaker/console${query}`);
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Ice Breaker console', level: 1 })).toBeVisible();
  await expect(page.locator('[data-test="ice-breaker-play"]')).toHaveAttribute('data-phase', /play|won/);
}

// Commit a field's text as the admin would: type it, then press Enter.
async function commit(page: Page, name: string, text: string): Promise<void> {
  const input = field(page, name);
  await input.fill(text);
  await input.press('Enter');
}

// Plays moves on the open board through the pointer, as a player would.
async function playMoves(page: Page, board: any, rules: any, list: string[]): Promise<void> {
  const canvas = canvasOf(page);
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('the canvas has no box');
  const layout = layoutBoard(board, resolveRules(rules), box.width);
  for (const step of list) {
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

function solution(seed = SEED, params = {}) {
  const board = generateBoard(seed, params);
  const solved = solve(board, DEFAULT_RULES);
  expect(solved.solved).toBe(true);
  return { board, steps: (solved.moves as string).split(','), min: solved.minMoves as number };
}

test.describe('who can open the console', () => {
  test('a Member is sent to the admin sign-in', async ({ page }) => {
    await seedTrustedSession(page);
    await page.goto('/games/ice-breaker/console');
    await expect(page).toHaveURL(/\/admin\/login\?redirect=/);
  });

  test('a Viewer is sent to the admin sign-in too', async ({ page }) => {
    await seedViewerSession(page);
    await page.goto('/games/ice-breaker/console');
    await expect(page).toHaveURL(/\/admin\/login\?redirect=/);
  });

  test('a Viewer playing the game loads no console file and sees no role marker', async ({ page }) => {
    await seedViewerSession(page);
    await page.route(/\/api\/games\/scores(\?|$)/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0, page: 1, page_size: 10 }) })
    );
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await page.goto('/games/ice-breaker?level=1');
    await dismissMobileSidebarIfPresent(page);
    await expect(page.locator('[data-test="ice-breaker-play"]')).toHaveAttribute('data-phase', 'play');
    await expect(page.locator('[data-test="ice-breaker-console-link"]')).toHaveCount(0);
    await expect(page.locator('[data-test="role-marker"]')).toHaveCount(0);
    expect(urls.filter((u) => /IceBreakerConsole|IceBreakerRoundPanel|solverWorker/.test(u))).toEqual([]);
    // The game's own chunk did load, so the list is not empty for a dull reason.
    expect(urls.some((u) => /IceBreakerView/.test(u))).toBe(true);
  });

  test('an Admin sees "[Admin only] Console" on the game page, and it opens the console on that seed', async ({ page }) => {
    await seedAdminSession(page);
    await page.route(/\/api\/games\/scores(\?|$)/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0, page: 1, page_size: 10 }) })
    );
    await page.goto(`/games/ice-breaker?seed=${SEED}`);
    await dismissMobileSidebarIfPresent(page);
    const link = page.locator('[data-test="ice-breaker-console-link"]');
    await expect(page.locator('[data-test="role-marker"]')).toHaveCount(1);
    await expect(link.locator('[data-test="role-marker"]')).toHaveText('Admin only');
    await link.getByRole('link', { name: 'Console' }).click();
    await expect(page).toHaveURL(new RegExp(`/games/ice-breaker/console\\?seed=${SEED}$`));
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(SEED)));
  });
});

test.describe('the console', () => {
  test.beforeEach(async ({ page }) => {
    await seedAdminSession(page);
  });

  test('draws the board the engine builds from the link, with the round line', async ({ page }) => {
    await forbidScores(page);
    await openConsole(page, `?seed=${SEED}&cellCount=60`);
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(SEED, { cellCount: 60 })));
    await expect(canvasOf(page)).toHaveAttribute('data-pieces', '60');
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 0 moves · Never scored`);
    await expect(count(page)).toHaveText('Command 0 of 0');
    // The play view's own Restart is the transport row's, once.
    await expect(page.locator('[data-test="ice-breaker-restart"]')).toHaveCount(0);
  });

  test('a console link with no seed gets one, in the URL', async ({ page }) => {
    await openConsole(page, '');
    await expect(page).toHaveURL(/\?seed=[a-z2-9]{8}$/);
    const seed = new URL(page.url()).searchParams.get('seed') as string;
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(seed)));
  });

  test('the fields rebuild the board on commit, and Back returns each board before', async ({ page }) => {
    await openConsole(page);
    const start = digest(generateBoard(SEED));
    await expect(canvasOf(page)).toHaveAttribute('data-board', start);
    await commit(page, 'seed', 'glacier-7');
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard('glacier-7')));
    await commit(page, 'cellCount', '60');
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard('glacier-7', { cellCount: 60 })));
    await expect(canvasOf(page)).toHaveAttribute('data-pieces', '60');
    const url = new URL(page.url());
    expect(url.searchParams.get('seed')).toBe('glacier-7');
    expect(url.searchParams.get('cellCount')).toBe('60');
    await page.goBack();
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard('glacier-7')));
    await expect(field(page, 'cellCount')).toHaveValue('40');
    await page.goBack();
    await expect(canvasOf(page)).toHaveAttribute('data-board', start);
    await expect(field(page, 'seed')).toHaveValue(SEED);
  });

  test('a value outside the engine limits is refused with its message, kept in the field, and the board stays', async ({ page }) => {
    await openConsole(page);
    const start = digest(generateBoard(SEED));
    const before = page.url();
    const cells = 'cellCount must be a whole number from 1 to 400';
    await commit(page, 'cellCount', '401');
    await expect(fieldRoot(page, 'cellCount')).toContainText(cells);
    await expect(field(page, 'cellCount')).toHaveValue('401');
    await commit(page, 'cellCount', '0.5');
    await expect(fieldRoot(page, 'cellCount')).toContainText(cells);
    await expect(field(page, 'cellCount')).toHaveValue('0.5');
    await commit(page, 'falloff', '-1');
    await expect(fieldRoot(page, 'falloff')).toContainText('falloff must be a number from 0 to 100');
    await expect(canvasOf(page)).toHaveAttribute('data-board', start);
    expect(page.url()).toBe(before);
    // A valid commit clears the refusal.
    await commit(page, 'cellCount', '41');
    await expect(fieldRoot(page, 'cellCount')).not.toContainText(cells);
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(SEED, { cellCount: 41, falloff: 6 })));
  });

  test("each field's hint is the engine's bound", async ({ page }) => {
    await openConsole(page);
    for (const name of Object.keys(PARAM_BOUNDS)) {
      await expect(fieldRoot(page, name)).toContainText(boundHint((PARAM_BOUNDS as any)[name]));
    }
    await expect(fieldRoot(page, 'cellCount')).toContainText('1 to 400, whole');
    await expect(fieldRoot(page, 'minEdgeLength')).toContainText('at least 0');
    await expect(fieldRoot(page, 'width')).toContainText('more than 0');
    await expect(fieldRoot(page, 'supportArea')).toContainText(boundHint(RULE_BOUNDS.supportArea));
  });

  test("the seed's bound is the play route's, and a longer seed is refused in the field", async ({ page }) => {
    // Design ack c102619 change 1: the hint and the check share one length,
    // so "Play this seed" never links to a seed the play route refuses.
    await openConsole(page);
    await expect(fieldRoot(page, 'seed')).toContainText(`up to ${SEED_MAX_LENGTH}`);
    expect(SEED_PATTERN.test('a'.repeat(SEED_MAX_LENGTH))).toBe(true);
    expect(SEED_PATTERN.test('a'.repeat(SEED_MAX_LENGTH + 1))).toBe(false);
    await commit(page, 'seed', 'a'.repeat(SEED_MAX_LENGTH + 1));
    await expect(fieldRoot(page, 'seed')).toContainText(`A seed is letters, digits, - and _, up to ${SEED_MAX_LENGTH} characters`);
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(SEED)));
    await commit(page, 'seed', 'a'.repeat(SEED_MAX_LENGTH));
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard('a'.repeat(SEED_MAX_LENGTH))));
  });

  test('impact hints follow the committed board, and a size that strands the impact is refused on that field', async ({ page }) => {
    await openConsole(page);
    await expect(fieldRoot(page, 'impactX')).toContainText('0 to 100; empty: from the seed');
    await commit(page, 'width', '120');
    await expect(fieldRoot(page, 'impactX')).toContainText('0 to 120; empty: from the seed');
    await field(page, 'impactX').fill('110');
    await commit(page, 'impactY', '30');
    const set = { width: 120, impact: { x: 110, y: 30 } };
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(SEED, set)));
    await commit(page, 'width', '100');
    await expect(fieldRoot(page, 'width')).toContainText('impact must be null or a point { x, y } on the board');
    await expect(field(page, 'width')).toHaveValue('100');
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(SEED, set)));
  });

  test('a link value the engine refuses builds the default, says so, and repeats only a short number', async ({ page }) => {
    await openConsole(page, `?seed=${SEED}&cellCount=9999`);
    await expect(notices(page)).toHaveText([
      "The link's cellCount 9999 was refused: cellCount must be a whole number from 1 to 400. Using the default.",
    ]);
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(generateBoard(SEED)));
    await expect(page).toHaveURL(new RegExp(`\\?seed=${SEED}$`));

    const junk = 'Call-support-now-'.repeat(12);
    await openConsole(page, `?seed=${SEED}&cellCount=${junk}`);
    await expect(notices(page)).toHaveText([
      "The link's cellCount was refused: cellCount must be a whole number from 1 to 400. Using the default.",
    ]);
    await expect(page.locator('body')).not.toContainText('Call-support-now');

    await openConsole(page, `?seed=${SEED}&lives=9`);
    await expect(notices(page)).toHaveText(['This link has a setting the console does not know. It was ignored.']);
  });

  test('commands: undo, redo, reload, a new command after Undo, and a board change', async ({ page }) => {
    const seen = await forbidScores(page);
    const { board, steps } = solution();
    await openConsole(page);
    await playMoves(page, board, DEFAULT_RULES, steps.slice(0, 2));
    await expect(count(page)).toHaveText('Command 2 of 2');
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 2 moves · Never scored`);
    await expect(commandItems(page)).toHaveCount(2);

    await page.locator('[data-test="console-undo"]').click();
    await expect(count(page)).toHaveText('Command 1 of 2');
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 1 move · Never scored`);
    await page.locator('[data-test="console-redo"]').click();
    await expect(count(page)).toHaveText('Command 2 of 2');
    await page.locator('[data-test="console-undo"]').click();

    await page.reload();
    await expect(count(page)).toHaveText('Command 1 of 2');
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 1 move · Never scored`);
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(board));
    await expect(commandItems(page)).toHaveCount(2);
    await expect(commandItems(page).nth(1)).toHaveAttribute('data-undone', 'true');

    // A different step from the same place drops the undone command.
    const game = createGame(board, DEFAULT_RULES);
    const first = steps[0];
    if (first[0] === 'm') move(game, Number(first.slice(1)));
    else mend(game, Number(first.slice(1)));
    const other = board.pieces.findIndex(
      (_p: any, q: number) => `m${q}` !== steps[1] && canStep(game.round, game.label, game.position, q)
    );
    expect(other).toBeGreaterThanOrEqual(0);
    await playMoves(page, board, DEFAULT_RULES, [`m${other}`]);
    await expect(count(page)).toHaveText('Command 2 of 2');
    await expect(commandItems(page).nth(1)).toContainText(`Step onto piece ${other}`);

    // A board change starts an empty round; Back returns this one.
    await commit(page, 'cellCount', '60');
    await expect(count(page)).toHaveText('Command 0 of 0');
    await page.goBack();
    await expect(count(page)).toHaveText('Command 2 of 2');
    await expect(canvasOf(page)).toHaveAttribute('data-board', digest(board));
    expect(seen).toEqual([]);
  });

  test('a step that sinks plays out, is listed as sunk, and the round starts again', async ({ page }) => {
    // At 80 pieces frost-42 has a start piece too small to hold the penguin.
    const board = generateBoard(SEED, { cellCount: 80 });
    const game = createGame(board, DEFAULT_RULES);
    const weak = board.pieces.findIndex(
      (_p: any, q: number) => canStep(game.round, game.label, BANK, q) && !supports(game.round, game.label, q)
    );
    expect(weak).toBeGreaterThanOrEqual(0);
    await openConsole(page, `?seed=${SEED}&cellCount=80`);
    await playMoves(page, board, DEFAULT_RULES, [`m${weak}`]);
    await expect(count(page)).toHaveText('Command 1 of 1');
    await expect(commandItems(page)).toHaveText([`Step onto piece ${weak} · sank, round restarted`]);
    // The sink finishes in the play view: recording the command must not
    // start the round over under it (a new board object per URL change did).
    await expect(page.locator('[data-test="ice-breaker-status"]')).toHaveText(
      'The penguin sank. The level starts again.'
    );
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 0 moves · Never scored`);
  });

  test('Play again goes to command 0 and keeps the list, so Redo replays it', async ({ page }) => {
    const seen = await forbidScores(page);
    const { board, steps } = solution();
    await openConsole(page);
    await playMoves(page, board, DEFAULT_RULES, steps);
    await expect(page.locator('[data-test="ice-breaker-win"]')).toBeVisible();
    await page.locator('[data-test="ice-breaker-play-again"]').click();
    await expect(count(page)).toHaveText(`Command 0 of ${steps.length}`);
    await expect(commandItems(page)).toHaveCount(steps.length);
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 0 moves · Never scored`);
    await page.locator('[data-test="console-redo"]').click();
    await expect(count(page)).toHaveText(`Command 1 of ${steps.length}`);
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 1 move · Never scored`);
    expect(seen).toEqual([]);
  });

  test('a command the engine refuses stops the replay there and says so', async ({ page }) => {
    const { steps } = solution();
    await openConsole(page, `?seed=${SEED}&cmds=${steps[0]},m9999`);
    await expect(notices(page)).toHaveText([
      'Command 2 was refused: piece 9999 is not a step away. The round stops before it.',
    ]);
    await expect(count(page)).toHaveText('Command 1 of 2');
    await expect(moves(page)).toHaveText(`Seed ${SEED} · 1 move · Never scored`);
  });

  test('a command list longer than the server accepts is refused before replay', async ({ page }) => {
    const long = Array.from({ length: 1400 }, () => 'm0').join(',');
    expect(long.length).toBeGreaterThan(4096);
    await openConsole(page, `?seed=${SEED}&cmds=${long}`);
    await expect(notices(page)).toHaveText(["This link's command list is too long to replay."]);
    await expect(count(page)).toHaveText('Command 0 of 0');
  });

  test("the solver's answer: fewest moves, not solvable, and gave up without blocking the page", async ({ page }) => {
    test.setTimeout(90000);
    const { min } = solution();
    await openConsole(page);
    await expect(solverLine(page)).toHaveText(`Fewest moves: ${min}`);

    // No piece touches either bank along an edge this long: no way across.
    await commit(page, 'minEdgeLength', '1000');
    await expect(solverLine(page)).toHaveText('Not solvable');

    // The work bound ends this solve in a few seconds on a loaded host and in
    // well under a second on a fast one, so no step may wait to see it running:
    // the worker is counted as it starts instead.
    let started = 0;
    page.on('worker', () => {
      started += 1;
    });
    await openConsole(page, `?seed=zz9&cellCount=400`);
    // The page answers whether or not the worker is still running: the panels hide and come back.
    await page.getByRole('button', { name: 'Hide panels' }).click();
    await expect(page.locator('[data-test="console-show-panels"]')).toBeVisible();
    await page.locator('[data-test="console-show-panels"]').click();
    await expect(solverLine(page)).toHaveText('Solver gave up', { timeout: 30000 });
    expect(started).toBe(1);
    await expect.poll(() => page.workers().length).toBe(0);
  });

  test('a solve that never answers counts up from 3 s and gives up at the 10 s budget', async ({ page }) => {
    test.setTimeout(60000);
    expect(solverWords(null, SOLVER_COUNT_FROM_S - 0.5)).toBe('Solving…');
    expect(solverWords(null, SOLVER_COUNT_FROM_S)).toBe(`Solving… ${SOLVER_COUNT_FROM_S}s`);
    expect(solverWords(null, 7.9)).toBe('Solving… 7s');
    // A worker that never replies: only the budget can end the wait.
    await stubSilentWorker(page);
    const started = Date.now();
    await openConsole(page);
    await expect(solverLine(page)).toHaveText(SOLVING);
    // The count shows from 3 s and rises while the wait goes on.
    const counted = /^Solving… (\d+)s$/;
    await expect(solverLine(page)).toHaveText(counted, { timeout: 8000 });
    const first = Number(counted.exec((await solverLine(page).textContent()) ?? '')?.[1]);
    expect(first).toBeGreaterThanOrEqual(SOLVER_COUNT_FROM_S);
    await expect
      .poll(async () => Number(counted.exec((await solverLine(page).textContent()) ?? '')?.[1] ?? 99), { timeout: 8000 })
      .toBeGreaterThan(first);
    await expect(solverLine(page)).toHaveText('Solver gave up', { timeout: 12000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(10000);
    expect(await page.evaluate(() => (window as any).__workers)).toBe(0);
    // A new board clears the answer and counts again from zero.
    await commit(page, 'cellCount', '41');
    await expect(solverLine(page)).toHaveText(SOLVING);
  });

  test('leaving the console mid-solve ends its worker', async ({ page }) => {
    await page.route(/\/api\/games\/scores(\?|$)/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0, page: 1, page_size: 10 }) })
    );
    // A worker that never replies, so the solve is still running when the page is left.
    await stubSilentWorker(page);
    await openConsole(page);
    await expect(solverLine(page)).toHaveText(SOLVING);
    expect(await page.evaluate(() => (window as any).__workers)).toBe(1);
    await page.locator('[data-test="application-back"]').click();
    await expect(page).toHaveURL(/\/games\/ice-breaker$/);
    expect(await page.evaluate(() => (window as any).__workers)).toBe(0);
  });

  test('a round won in the console is never scored, and "Play this seed" is offered only for a seed-only round', async ({ page }) => {
    const seen = await forbidScores(page);
    const { board, steps } = solution();
    await openConsole(page);
    const play = page.locator('[data-test="round-play-seed"]');
    await expect(play).toHaveAttribute('href', `/games/ice-breaker?seed=${SEED}`);
    await playMoves(page, board, DEFAULT_RULES, steps);
    await expect(page.locator('[data-test="ice-breaker-win"]')).toBeVisible();
    await expect(page.locator('[data-test="ice-breaker-save"]')).toHaveCount(0);
    await expect(page.locator('[data-test="ice-breaker-next"]')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(seen).toEqual([]);
    await commit(page, 'cellCount', '60');
    await expect(play).toHaveCount(0);
  });

  test('Copy link writes the page URL, and the panels hide and come back', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (t: string) => ((window as any).__copied.push(t), Promise.resolve()) },
      });
    });
    const { board, steps } = solution();
    await openConsole(page);
    await playMoves(page, board, DEFAULT_RULES, steps.slice(0, 1));
    await expect(count(page)).toHaveText('Command 1 of 1');
    await page.locator('[data-test="round-copy-link"]').click();
    await expect(page.locator('[data-test="round-copied"]')).toHaveText('Link copied.');
    expect(await page.evaluate(() => (window as any).__copied)).toEqual([page.url()]);
    expect(page.url()).toContain(`cmds=${steps[0]}`);

    await page.getByRole('button', { name: 'Hide panels' }).click();
    await expect(page.locator('[data-test="round-panel"]')).toHaveCount(0);
    await page.locator('[data-test="console-show-panels"]').click();
    await expect(page.locator('[data-test="round-panel"]')).toBeVisible();
  });
});

test('an engine refusal shows its own words; any other fault is never shown', () => {
  expect(engineRefusal(() => PARAM_BOUNDS)).toBeNull();
  expect(
    engineRefusal(() => {
      throw new RangeError('cellCount must be a whole number from 1 to 400');
    }),
  ).toBe('cellCount must be a whole number from 1 to 400');
  // A fault that is not the engine's refusal goes up, not onto the page.
  const fault = new TypeError("Cannot read properties of undefined (reading 'x')");
  expect(() =>
    engineRefusal(() => {
      throw fault;
    }),
  ).toThrow(fault);
});
