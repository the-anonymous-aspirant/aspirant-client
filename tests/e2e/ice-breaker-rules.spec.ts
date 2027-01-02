import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIDE } from '../../src/lib/iceBreaker/shatter.js';
import { generateBoard } from '../../src/lib/iceBreaker/board.js';
import {
  BANK,
  DEFAULT_RULES,
  canStep,
  createGame,
  groupArea,
  hasWon,
  joinLabels,
  mend,
  move,
  parseMoves,
  prepareRound,
  replay,
  resolveRules,
  sidePieces,
  stability,
  supports,
  freshLabels,
} from '../../src/lib/iceBreaker/rules.js';
import { DEFAULT_MAX_STATES, MAX_SOLVER_WORK, solve } from '../../src/lib/iceBreaker/solver.js';
import { execFileSync } from 'node:child_process';
import { LEVELS, getLevel, levelMode } from '../../src/lib/iceBreaker/levels.js';

// The Ice Breaker rules, solver and fixed levels (system_3 #15471; plan
// c101760, amended c101767 after review c101765; the mend rule is the
// operator's choice in c101768 on #15407). Pure modules, tested node-side as
// ice-breaker-engine.spec.ts does; only the cross-engine case uses a page,
// and only about:blank.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Board = any;

const REPO = fileURLToPath(new URL('../..', import.meta.url));

// A hand-built board: a grid of unit rectangles, `cols` wide and `rows` high,
// with each piece's area set by `areas` (row by row, bottom row first). The
// rules read only areas, neighbours, edges and side labels, so the geometry
// need not match the areas.
function gridBoard(cols: number, rows: number, areas: number[]): Board {
  const pieces: any[] = [];
  const edges: any[] = [];
  const id = (c: number, r: number) => r * cols + c;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = id(c, r);
      const neighbours = [];
      if (r > 0) neighbours.push(id(c, r - 1));
      if (c > 0) neighbours.push(id(c - 1, r));
      if (c < cols - 1) neighbours.push(id(c + 1, r));
      if (r < rows - 1) neighbours.push(id(c, r + 1));
      pieces.push({
        id: i,
        polygon: [
          { x: c, y: r, label: r === 0 ? SIDE.bottom : id(c, r - 1) },
          { x: c + 1, y: r, label: c === cols - 1 ? SIDE.right : id(c + 1, r) },
          { x: c + 1, y: r + 1, label: r === rows - 1 ? SIDE.top : id(c, r + 1) },
          { x: c, y: r + 1, label: c === 0 ? SIDE.left : id(c - 1, r) },
        ],
        area: areas[i],
        neighbours: neighbours.sort((a, b) => a - b),
      });
    }
  }
  for (const p of pieces) for (const q of p.neighbours) if (q > p.id) edges.push({ id: edges.length, a: p.id, b: q, length: 1 });
  return { seed: 'grid', params: { width: cols, height: rows, minEdgeLength: 0.5 }, width: cols, height: rows, pieces, edges };
}

const edgeId = (board: Board, a: number, b: number) =>
  board.edges.find((e: any) => (e.a === a && e.b === b) || (e.a === b && e.b === a)).id;

// The oracle: breadth-first search over every legal action, no pruning and no
// heuristic. Only for boards small enough to enumerate.
function bruteForce(board: Board, rules: object, cap = 400000): number | null | 'cap' {
  const round = prepareRound(board, rules);
  const key = (p: number, l: Int32Array) => `${p}|${Array.from(l).join(',')}`;
  let frontier = [{ pos: BANK, label: freshLabels(round.n) }];
  const seen = new Set([key(BANK, frontier[0].label)]);
  for (let depth = 0; frontier.length; depth++) {
    const next: typeof frontier = [];
    for (const s of frontier) {
      if (hasWon(round, s.label, s.pos)) return depth;
      for (let q = 0; q < round.n; q++) {
        if (canStep(round, s.label, s.pos, q) && supports(round, s.label, q)) {
          const k = key(q, s.label);
          if (!seen.has(k)) {
            seen.add(k);
            next.push({ pos: q, label: s.label });
          }
        }
      }
      for (const [a, b] of round.edges) {
        if (s.label[a] === s.label[b]) continue;
        const l = joinLabels(s.label, a, b);
        const k = key(s.pos, l);
        if (!seen.has(k)) {
          seen.add(k);
          next.push({ pos: s.pos, label: l });
        }
      }
      if (seen.size > cap) return 'cap';
    }
    frontier = next;
  }
  return null;
}

// The fewest pieces on a bank-to-bank chain, ignoring support entirely.
function shortestChain(board: Board): number {
  const round = prepareRound(board, {});
  const dist = new Array(round.n).fill(Infinity);
  const queue = [...round.goal];
  for (const g of round.goal) dist[g] = 0;
  for (let h = 0; h < queue.length; h++) {
    for (const y of round.neighbours[queue[h]]) {
      if (dist[y] === Infinity) {
        dist[y] = dist[queue[h]] + 1;
        queue.push(y);
      }
    }
  }
  return 1 + Math.min(...round.start.map((s: number) => dist[s]));
}

const mendCount = (moves: string) => moves.split(',').filter((t) => t.startsWith('e')).length;

test.describe('Ice Breaker rules', () => {
  test('rules: defaults, and every bad value is refused', () => {
    expect(resolveRules()).toEqual({ ...DEFAULT_RULES });
    expect(DEFAULT_RULES.mend).toBe('weight');
    for (const bad of [
      { wobble: 1 },
      { supportArea: 0 },
      { supportArea: -5 },
      { supportArea: Number.NaN },
      { supportArea: Infinity },
      { supportArea: '150' },
      { startSide: 'north' },
      { goalSide: 'left' },
      { mend: 'glue' },
    ]) {
      expect(() => resolveRules(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
  });

  test('banks: side pieces on a grid and on a shattered board', () => {
    const g = gridBoard(3, 2, [1, 1, 1, 1, 1, 1]);
    expect(sidePieces(g, 'left')).toEqual([0, 3]);
    expect(sidePieces(g, 'right')).toEqual([2, 5]);
    expect(sidePieces(g, 'bottom')).toEqual([0, 1, 2]);
    expect(sidePieces(g, 'top')).toEqual([3, 4, 5]);
    const b = generateBoard('penguin');
    const left = sidePieces(b, 'left');
    const right = sidePieces(b, 'right');
    expect(left.length).toBeGreaterThan(0);
    expect(right.length).toBeGreaterThan(0);
    // Control, independent of sidePieces: every left piece has a vertex on x = 0.
    for (const i of left) expect(b.pieces[i].polygon.some((v: any) => v.x === 0)).toBe(true);
    expect(left.filter((i: number) => right.includes(i))).toEqual([]);
  });

  test('stability: below, at and above the threshold, and a group after a mend', () => {
    const g = gridBoard(3, 1, [10, 20, 30]);
    const round = prepareRound(g, { supportArea: 20 });
    const label = freshLabels(3);
    expect(stability(round, label, 0)).toBe(0.5);
    expect(stability(round, label, 1)).toBe(1);
    expect(stability(round, label, 2)).toBe(1);
    const wide = prepareRound(g, { supportArea: 40 });
    const joined = joinLabels(label, 0, 1);
    expect(groupArea(wide, joined, 0)).toBe(30);
    expect(stability(wide, joined, 0)).toBe(0.75);
    expect(stability(wide, joined, 1)).toBe(0.75);
    expect(stability(wide, joined, 2)).toBe(0.75);
    expect(stability(wide, joinLabels(joined, 1, 2), 2)).toBe(1);
  });

  test('group area is summed in piece id order, whatever the mend order', () => {
    // 0.1 + 0.2 + 0.3 differs from 0.3 + 0.2 + 0.1 in floating point; the
    // rule fixes one order so a replay elsewhere can match it bit for bit.
    const g = gridBoard(3, 1, [0.1, 0.2, 0.3]);
    const round = prepareRound(g, { supportArea: 0.6 });
    const a = joinLabels(joinLabels(freshLabels(3), 2, 1), 1, 0);
    const b = joinLabels(joinLabels(freshLabels(3), 0, 1), 1, 2);
    expect(groupArea(round, a, 2)).toBe(0.1 + 0.2 + 0.3);
    expect(groupArea(round, b, 0)).toBe(0.1 + 0.2 + 0.3);
    expect(0.1 + 0.2 + 0.3).not.toBe(0.3 + 0.2 + 0.1);
  });

  test('move: a step onto a piece that cannot hold the penguin sinks it and restarts', () => {
    const g = gridBoard(4, 1, [30, 10, 30, 30]);
    const game = createGame(g, { supportArea: 20 });
    expect(move(game, 2)).toEqual({ ok: false, reason: 'piece 2 is not a step away' });
    expect(game.moves).toBe(0);
    expect(move(game, 0)).toEqual({ ok: true, sunk: false, won: false });
    expect(mend(game, edgeId(g, 2, 3)).ok).toBe(true);
    expect(game.moves).toBe(2);
    expect(move(game, 1)).toEqual({ ok: true, sunk: true, won: false });
    expect(game.position).toBe(BANK);
    expect(game.moves).toBe(0);
    expect(game.log).toEqual([]);
    expect(Array.from(game.label)).toEqual([0, 1, 2, 3]);
    expect(game.sinks).toBe(1);
  });

  test('mend: sums the pair, counts a move, chimes once, and refuses a repeat', () => {
    const g = gridBoard(4, 1, [10, 10, 30, 10]);
    const game = createGame(g, { supportArea: 20 });
    const e01 = edgeId(g, 0, 1);
    expect(mend(game, e01)).toEqual({ ok: true, newlySupported: true, won: false });
    expect(groupArea(game.round, game.label, 1)).toBe(20);
    expect(game.moves).toBe(1);
    expect(game.log).toEqual([`e${e01}`]);
    expect(mend(game, e01)).toEqual({ ok: false, reason: `edge ${e01} is already mended` });
    expect(mend(game, 99)).toEqual({ ok: false, reason: 'there is no edge 99' });
    expect(game.moves).toBe(1);
    // Piece 2 already holds the penguin, so joining 3 to it is no chime.
    expect(mend(game, edgeId(g, 2, 3))).toEqual({ ok: true, newlySupported: false, won: false });
  });

  test('win: standing on a far-bank piece wins, and nothing moves after', () => {
    const g = gridBoard(3, 1, [30, 30, 30]);
    const game = createGame(g, { supportArea: 20 });
    move(game, 0);
    move(game, 1);
    expect(move(game, 2)).toEqual({ ok: true, sunk: false, won: true });
    expect(game.moves).toBe(3);
    expect(move(game, 1)).toEqual({ ok: false, reason: 'the level is already won' });
    expect(mend(game, 0)).toEqual({ ok: false, reason: 'the level is already won' });
    expect(game.moves).toBe(3);
  });

  test('adjacency after a mend: tile joins the neighbours, weight keeps them per piece', () => {
    const g = gridBoard(4, 1, [30, 30, 30, 30]);
    const e01 = edgeId(g, 0, 1);
    for (const mode of ['tile', 'weight']) {
      const round = prepareRound(g, { supportArea: 20, mend: mode });
      const before = freshLabels(4);
      const after = joinLabels(before, 0, 1);
      expect(canStep(round, before, 0, 2), mode).toBe(false);
      expect(canStep(round, before, 0, 1), mode).toBe(true);
      if (mode === 'tile') {
        // The group {0, 1} now borders piece 2, and is no longer a step from itself.
        expect(canStep(round, after, 0, 2)).toBe(true);
        expect(canStep(round, after, 0, 1)).toBe(false);
        expect(canStep(round, after, BANK, 1)).toBe(true);
      } else {
        expect(canStep(round, after, 0, 2)).toBe(false);
        expect(canStep(round, after, 0, 1)).toBe(true);
        expect(canStep(round, after, BANK, 1)).toBe(false);
      }
    }
  });

  test('the move string parses strictly', () => {
    expect(parseMoves('')).toEqual([]);
    expect(parseMoves('m3,e12,m0')).toEqual([
      { kind: 'move', id: 3 },
      { kind: 'mend', id: 12 },
      { kind: 'move', id: 0 },
    ]);
    for (const bad of ['x1', 'm01', 'm', ' m1', 'm1,', 'm1,,m2', 'm12345', 'm-1', 'M1']) {
      expect(() => parseMoves(bad), bad).toThrow(RangeError);
    }
    // A refusal names the position, never the submitted text.
    expect(() => parseMoves('m1,<b>x</b>')).toThrow(/^move 2 is not m<piece> or e<edge>$/);
    expect(() => parseMoves(7 as any)).toThrow(TypeError);
  });
});

test.describe('Ice Breaker solver', () => {
  test('known answers on hand-built grids', () => {
    // All pieces hold: walk straight across.
    const walk = solve(gridBoard(3, 1, [30, 30, 30]), { supportArea: 20 });
    expect(walk).toMatchObject({ solved: true, minMoves: 3, moves: 'm0,m1,m2' });

    // A weak middle piece: one mend, then three steps.
    const weak = gridBoard(3, 1, [30, 10, 30]);
    const mended = solve(weak, { supportArea: 20 });
    expect(mended).toMatchObject({ solved: true, minMoves: 4 });
    expect(mendCount(mended.moves)).toBe(1);

    // A detour along the top row beats mending the weak bottom row.
    const detour = gridBoard(3, 2, [30, 5, 30, 30, 30, 30]);
    expect(solve(detour, { supportArea: 20 })).toMatchObject({ solved: true, minMoves: 3, moves: 'm3,m4,m5' });

    // Four weak pieces: weight mends all three edges and still walks four
    // steps; tile mends them into one piece and steps once.
    const weakRow = gridBoard(4, 1, [10, 10, 10, 10]);
    expect(solve(weakRow, { supportArea: 40, mend: 'weight' })).toMatchObject({ solved: true, minMoves: 7 });
    expect(solve(weakRow, { supportArea: 40, mend: 'tile' })).toMatchObject({ solved: true, minMoves: 4 });
    expect(bruteForce(weakRow, { supportArea: 40, mend: 'weight' })).toBe(7);
    expect(bruteForce(weakRow, { supportArea: 40, mend: 'tile' })).toBe(4);
  });

  test('unsolvable and state-bound', () => {
    const g = gridBoard(3, 1, [10, 10, 10]);
    expect(solve(g, { supportArea: 31 })).toMatchObject({ solved: false, reason: 'unsolvable' });
    expect(bruteForce(g, { supportArea: 31 })).toBe(null);
    const top = getLevel(10);
    const bounded = solve(generateBoard(top.seed, top.params), top.rules, { maxStates: 5 });
    expect(bounded).toMatchObject({ solved: false, reason: 'state-bound' });
  });

  test('work bound: a 400-piece board gives up within explored x pieces, under a 256 MiB heap (#15476)', () => {
    test.setTimeout(180000);
    // maxStates alone let memory grow with the board: each explored state
    // keeps its group graph alive in the queue. The work bound caps
    // explored x pieces, so the give-up point shrinks as boards grow.
    expect(MAX_SOLVER_WORK).toBeLessThan(DEFAULT_MAX_STATES * 400);
    // First in a child with a fixed heap: an unbounded queue ends it with an
    // out-of-memory abort, which execFileSync throws on, before this process
    // tries the same solve.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const lib = (f: string) => new URL(`file://${path.resolve(here, '../../src/lib/iceBreaker', f)}`).href;
    const code = [
      `const { generateBoard } = await import(${JSON.stringify(lib('board.js'))});`,
      `const { solve } = await import(${JSON.stringify(lib('solver.js'))});`,
      `const r = solve(generateBoard('zz9', { cellCount: 400 }), {});`,
      `process.stdout.write(JSON.stringify({ reason: r.reason, explored: r.explored }));`,
    ].join('\n');
    const out = execFileSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', code], {
      encoding: 'utf8',
      timeout: 170000,
    });
    const big = generateBoard('zz9', { cellCount: 400 });
    const r = solve(big, DEFAULT_RULES);
    expect(JSON.parse(out)).toEqual({ reason: 'state-bound', explored: r.explored });
    expect(r).toMatchObject({ solved: false, reason: 'state-bound' });
    expect(r.explored * big.pieces.length).toBeLessThanOrEqual(MAX_SOLVER_WORK + big.pieces.length);
    expect(r.explored).toBeLessThan(DEFAULT_MAX_STATES);
  });

  test('oracle: the solver matches brute force on small boards, in both modes', () => {
    test.setTimeout(60000);
    let compared = 0;
    let unsolvable = 0;
    let mends = 0;
    for (const mode of ['weight', 'tile']) {
      for (const cells of [5, 7, 9]) {
        // The last threshold is above the whole board's area: unsolvable.
        for (const ratio of [0.8, 1.5, 2.5, 4, cells * 1.01]) {
          for (let i = 0; i < 3; i++) {
            const b = generateBoard(`oracle-${cells}-${i}`, { cellCount: cells });
            const rules = { mend: mode, supportArea: (ratio * 6000) / cells };
            const want = bruteForce(b, rules);
            expect(want, `${mode} ${cells} ${ratio} ${i}`).not.toBe('cap');
            const got = solve(b, rules);
            expect(got.solved ? got.minMoves : null, `${mode} ${cells} ${ratio} ${i}`).toBe(want);
            if (got.solved) {
              expect(replay(b, rules, got.moves)).toEqual({ valid: true, moves: want });
              mends += mendCount(got.moves);
            } else unsolvable++;
            compared++;
          }
        }
      }
    }
    expect(compared).toBe(90);
    // Controls: the sample holds both outcomes, and answers that need mends.
    expect(unsolvable).toBeGreaterThan(0);
    expect(unsolvable).toBeLessThan(compared);
    expect(mends).toBeGreaterThan(0);
  });

  test('under tile, the optimum is the shortest bank-to-bank chain (the finding behind c101759)', () => {
    let differs = 0;
    for (let i = 0; i < 6; i++) {
      const b = generateBoard(`chain-${i}`, { cellCount: 24 });
      const chain = shortestChain(b);
      for (const supportArea of [100, 150, 250]) {
        expect(solve(b, { supportArea, mend: 'tile' }).minMoves).toBe(chain);
        if (solve(b, { supportArea, mend: 'weight' }).minMoves > chain) differs++;
      }
    }
    // Control: under weight, support does change some answers.
    expect(differs).toBeGreaterThan(0);
  });
});

test.describe('Ice Breaker replay', () => {
  test('tampered move strings are refused', () => {
    const lv = getLevel(3);
    const b = generateBoard(lv.seed, lv.params);
    const { moves } = solve(b, lv.rules);
    expect(replay(b, lv.rules, moves)).toEqual({ valid: true, moves: lv.minMoves });

    const tokens = moves.split(',');
    const round = prepareRound(b, lv.rules);
    const notStart = b.pieces.findIndex((p: any) => !round.start.includes(p.id));
    const weakStart = round.start.find((s: number) => !supports(round, freshLabels(round.n), s));
    expect(weakStart, 'level 3 has a start piece that cannot hold the penguin').not.toBeUndefined();

    const cases: [string, RegExp][] = [
      ['x1', /^move 1 is not m<piece> or e<edge>$/],
      ['m1,m12345', /^move 2 is not m<piece> or e<edge>$/],
      [`m${notStart}`, /is not a step away/],
      [`m${weakStart}`, /sank/],
      [`${moves},m0`, /already won/],
      [tokens.slice(0, -1).join(','), /do not reach the far bank/],
      ['', /do not reach the far bank/],
      [`e${b.edges.length}`, /there is no edge/],
    ];
    for (const [text, why] of cases) {
      const r = replay(b, lv.rules, text);
      expect(r.valid, text).toBe(false);
      expect(r.reason, text).toMatch(why);
    }
  });
});

test.describe('Ice Breaker levels', () => {
  test('ten levels, each won at its pinned minimum within 2000 ms', () => {
    test.setTimeout(60000);
    expect(LEVELS.map((l) => l.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const mins: number[] = [];
    const mends: number[] = [];
    for (const lv of LEVELS) {
      expect(levelMode(lv.level)).toBe(`level-${lv.level}`);
      expect(lv.rules.mend).toBe('weight');
      const b = generateBoard(lv.seed, lv.params);
      const t0 = performance.now();
      const s = solve(b, lv.rules);
      const ms = performance.now() - t0;
      expect(ms, `level ${lv.level} took ${Math.round(ms)} ms`).toBeLessThan(2000);
      expect(s, `level ${lv.level}`).toMatchObject({ solved: true, minMoves: lv.minMoves });
      expect(replay(b, lv.rules, s.moves)).toEqual({ valid: true, moves: lv.minMoves });
      mins.push(s.minMoves);
      mends.push(mendCount(s.moves));
    }
    for (let i = 1; i < mins.length; i++) {
      expect(mins[i]).toBeGreaterThanOrEqual(mins[i - 1]);
      expect(mends[i]).toBeGreaterThanOrEqual(mends[i - 1]);
    }
    expect(mins[9]).toBeGreaterThanOrEqual(3 * mins[0]);
    expect(mends[0]).toBe(0);
    expect(mends[1]).toBeGreaterThanOrEqual(1);
    expect(() => getLevel(11)).toThrow(RangeError);
  });

  test('cross-engine: the browser under test solves levels to the same moves as node', async ({ page }) => {
    test.setTimeout(60000);
    const dir = path.join(REPO, 'src/lib/iceBreaker');
    const source = ['rng.js', 'shatter.js', 'board.js', 'rules.js', 'solver.js', 'levels.js']
      .map((f) => readFileSync(path.join(dir, f), 'utf8'))
      .join('\n')
      .replace(/^import .* from '\.\/[a-z]+\.js';$/gm, '')
      .replace(/^export /gm, '');
    expect(source).not.toMatch(/^\s*(import|export)\b/m);
    for (const n of [3, 6]) {
      const expr = `(() => { ${source}\n const lv = getLevel(${n}); return solve(generateBoard(lv.seed, lv.params), lv.rules).moves; })()`;
      const inBrowser = await page.evaluate(expr);
      const lv = getLevel(n);
      expect(inBrowser).toBe(solve(generateBoard(lv.seed, lv.params), lv.rules).moves);
    }
  });
});
