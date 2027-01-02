import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng, hashSeed } from '../../src/lib/iceBreaker/rng.js';
import { DEFAULT_PARAMS, PARAM_BOUNDS, resolveParams } from '../../src/lib/iceBreaker/shatter.js';
import { generateBoard, serializeBoard } from '../../src/lib/iceBreaker/board.js';

// The Ice Breaker engine: seeded shatter generator and piece graph
// (system_3 #15408; plan c101705, amended c101720 after review c101718).
// The client has no unit runner, so the pure modules are tested through this
// one, as invoicing-amounts.spec.ts does. Only the cross-engine case touches
// a page, and only about:blank: it runs the same modules inside the browser
// under test (Chromium, and WebKit for mobile-safari) and compares bytes.

type Pt = { x: number; y: number; label?: number };
type Piece = { id: number; polygon: Pt[]; area: number; centroid: Pt; neighbours: number[] };
type Edge = { id: number; a: number; b: number; from: Pt; to: Pt; length: number };
type Board = { width: number; height: number; impact: Pt; params: typeof DEFAULT_PARAMS; pieces: Piece[]; edges: Edge[] };

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const SEED = 'penguin';
// SHA-256 of serializeBoard(generateBoard('penguin')) with DEFAULT_PARAMS.
// A change here is a change to every seeded board: it must be deliberate.
const PENGUIN_DIGEST = '81ae412323240f11ba76025d0ff4a6fecec122ac7c7cb40225fe4dad69a32ab7';

const board = (seed = SEED, params = {}) => generateBoard(seed, params) as unknown as Board;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

test.describe('Ice Breaker engine', () => {
  test('rng: a seed gives the same stream, and different seeds differ', () => {
    const a = createRng('floe');
    const b = createRng('floe');
    const c = createRng('floes');
    const sa = Array.from({ length: 50 }, () => a());
    const sb = Array.from({ length: 50 }, () => b());
    const sc = Array.from({ length: 50 }, () => c());
    expect(sa).toEqual(sb);
    expect(sa).not.toEqual(sc);
    for (const v of sa) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    // FNV-1a's published offset basis: the empty string hashes to it.
    expect(hashSeed('')).toBe(0x811c9dc5);
    expect(hashSeed('a')).toBe(0xe40c292c);
  });

  test('determinism: the penguin board hashes to its pinned digest, twice', () => {
    const first = serializeBoard(board());
    const second = serializeBoard(board());
    expect(second).toBe(first);
    expect(sha256(first)).toBe(PENGUIN_DIGEST);
    // A different seed is a different board.
    expect(sha256(serializeBoard(board('walrus')))).not.toBe(PENGUIN_DIGEST);
  });

  test('cross-engine: the browser under test builds the same bytes as node', async ({ page }) => {
    // Inline the three modules, in dependency order, as one script: drop
    // their import lines and `export` keywords. No server route is involved.
    const dir = path.join(REPO, 'src/lib/iceBreaker');
    const source = ['rng.js', 'shatter.js', 'board.js']
      .map((f) => readFileSync(path.join(dir, f), 'utf8'))
      .join('\n')
      .replace(/^import .* from '\.\/[a-z]+\.js';$/gm, '')
      .replace(/^export /gm, '');
    expect(source).not.toMatch(/^\s*(import|export)\b/m);
    for (const [seed, params] of [
      [SEED, {}],
      ['walrus', { cellCount: 120, falloff: 20, minEdgeLength: 0.25 }],
      ['krill', { width: 37.5, height: 91, cellCount: 7, impact: { x: 1, y: 90 } }],
    ] as const) {
      const expr = `(() => { ${source}\n return serializeBoard(generateBoard(${JSON.stringify(seed)}, ${JSON.stringify(params)})); })()`;
      const inBrowser = await page.evaluate(expr);
      expect(inBrowser).toBe(serializeBoard(generateBoard(seed, params)));
    }
  });

  test('partition: the pieces tile the board, with no overlap and no gap', () => {
    for (const [seed, params] of [
      [SEED, {}],
      ['walrus', { cellCount: 120, falloff: 20 }],
      ['krill', { width: 37.5, height: 91, cellCount: 7, impact: { x: 1, y: 90 } }],
    ] as const) {
      const b = board(seed, params);
      const W = b.width;
      const H = b.height;
      const sum = b.pieces.reduce((s, p) => s + p.area, 0);
      expect(Math.abs(sum - W * H) / (W * H)).toBeLessThan(1e-9);
      for (const p of b.pieces) expect(p.area).toBeGreaterThan(0);

      // Independent of the clipper: a point-in-convex-polygon test by cross
      // products. Every sample point strictly inside some piece must be inside
      // exactly one, and every sample point must be inside or on one.
      const side = (poly: Pt[], x: number, y: number) => {
        let min = Infinity;
        for (let k = 0; k < poly.length; k++) {
          const a = poly[k];
          const c = poly[(k + 1) % poly.length];
          const ex = c.x - a.x;
          const ey = c.y - a.y;
          const len = Math.sqrt(ex * ex + ey * ey);
          // Signed distance to the edge's line, positive inside (CCW).
          min = Math.min(min, (ex * (y - a.y) - ey * (x - a.x)) / len);
        }
        return min;
      };
      const eps = 1e-7 * Math.max(W, H);
      const N = 61;
      const bad: string[] = [];
      let strictlyInside = 0;
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          // Offset from the grid so samples rarely land on an edge.
          const x = ((i + 0.37) / N) * W;
          const y = ((j + 0.61) / N) * H;
          let inside = 0;
          let onOrInside = 0;
          for (const p of b.pieces) {
            const v = side(p.polygon, x, y);
            if (v > eps) inside++;
            if (v >= -eps) onOrInside++;
          }
          if (inside > 1) bad.push(`(${x}, ${y}) inside ${inside} pieces`);
          if (onOrInside < 1) bad.push(`(${x}, ${y}) inside no piece`);
          if (inside === 1) strictlyInside++;
        }
      }
      expect(bad, `partition of ${seed}`).toEqual([]);
      // Nearly every sample is strictly inside one piece: the check is live.
      expect(strictlyInside).toBeGreaterThan(0.95 * N * N);
    }
  });

  test('graph: neighbours are symmetric, every shared edge is listed once, and the graph is connected', () => {
    for (const [seed, params] of [
      [SEED, {}],
      ['walrus', { cellCount: 120, falloff: 20, minEdgeLength: 0.25 }],
      ['orca', { minEdgeLength: 0 }],
    ] as const) {
      const b = board(seed, params);
      const min = b.params.minEdgeLength;
      const n = b.pieces.length;
      const key = (a: number, c: number) => `${Math.min(a, c)}-${Math.max(a, c)}`;

      // Listed once, lower id first, and longer than the minimum.
      const listed = new Set<string>();
      const bad: string[] = [];
      for (const e of b.edges) {
        if (!(e.a < e.b)) bad.push(`edge ${e.id} is not lower id first`);
        if (listed.has(key(e.a, e.b))) bad.push(`edge ${key(e.a, e.b)} listed twice`);
        listed.add(key(e.a, e.b));
        if (!(e.length > min)) bad.push(`edge ${e.id} is not longer than ${min}`);
      }

      // Stored neighbours are symmetric and equal the set the edges give.
      const fromEdges = b.pieces.map(() => new Set<number>());
      for (const e of b.edges) {
        fromEdges[e.a].add(e.b);
        fromEdges[e.b].add(e.a);
      }
      for (const p of b.pieces) {
        for (const q of p.neighbours) if (!b.pieces[q].neighbours.includes(p.id)) bad.push(`${p.id} lists ${q}, not back`);
        if ([...fromEdges[p.id]].sort((x, y) => x - y).join() !== p.neighbours.join()) bad.push(`${p.id}'s neighbours differ from its edges`);
      }

      // Complete: read the stored polygons directly. Every bisector edge a->b
      // whose length, and its twin's in b, both exceed the minimum is listed.
      const labelled = b.pieces.map((p) => {
        const m = new Map<number, number>();
        p.polygon.forEach((v, k) => {
          if (v.label === undefined || v.label < 0) return;
          const w = p.polygon[(k + 1) % p.polygon.length];
          m.set(v.label, Math.hypot(w.x - v.x, w.y - v.y));
        });
        return m;
      });
      let twins = 0;
      for (let a = 0; a < n; a++) {
        for (const [c, len] of labelled[a]) {
          const other = labelled[c].get(a);
          if (other !== undefined && len > min && other > min) {
            twins++;
            if (!listed.has(key(a, c))) bad.push(`shared edge ${key(a, c)} is missing from edges`);
            // The two sides see the same segment.
            if (!(Math.abs(len - other) < 1e-9 * Math.max(b.width, b.height))) bad.push(`${key(a, c)}: sides differ`);
          }
        }
      }
      expect(bad, `graph of ${seed}`).toEqual([]);
      expect(twins).toBe(2 * b.edges.length);
      expect(b.edges.length).toBeGreaterThan(n - 1);

      // Connected: a walk over the edges reaches every piece.
      const seen = new Set([0]);
      const queue = [0];
      while (queue.length) {
        const p = queue.shift() as number;
        for (const q of b.pieces[p].neighbours) {
          if (!seen.has(q)) {
            seen.add(q);
            queue.push(q);
          }
        }
      }
      expect(seen.size).toBe(n);
    }
  });

  test('parameters: cellCount sets the piece count; falloff crowds pieces at the impact', () => {
    for (const cellCount of [1, 20, 60, 400]) {
      expect(board(SEED, { cellCount }).pieces.length).toBe(cellCount);
    }
    // Near (centroid closer to the impact than the median piece) versus far.
    const nearFarRatio = (falloff: number) => {
      let near = 0;
      let far = 0;
      // Averaged over seeds so one lucky board decides nothing.
      for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
        const b = board(seed, { cellCount: 60, falloff });
        const dist = (p: Piece) => Math.hypot(p.centroid.x - b.impact.x, p.centroid.y - b.impact.y);
        const sorted = b.pieces.slice().sort((p, q) => dist(p) - dist(q));
        const half = sorted.length / 2;
        near += sorted.slice(0, half).reduce((s, p) => s + p.area, 0) / half;
        far += sorted.slice(half).reduce((s, p) => s + p.area, 0) / half;
      }
      return near / far;
    };
    const crowded = nearFarRatio(6);
    const even = nearFarRatio(0);
    expect(crowded).toBeLessThan(1);
    // The control: with no falloff the contrast is much weaker.
    expect(crowded).toBeLessThan(even * 0.75);

    // A given impact is used as given; a drawn one lies in the middle 60%.
    expect(board(SEED, { impact: { x: 3, y: 4 } }).impact).toEqual({ x: 3, y: 4 });
    const drawn = board(SEED).impact;
    expect(drawn.x).toBeGreaterThanOrEqual(0.2 * DEFAULT_PARAMS.width);
    expect(drawn.x).toBeLessThanOrEqual(0.8 * DEFAULT_PARAMS.width);
    expect(drawn.y).toBeGreaterThanOrEqual(0.2 * DEFAULT_PARAMS.height);
    expect(drawn.y).toBeLessThanOrEqual(0.8 * DEFAULT_PARAMS.height);

    // Every parameter has a default, and a bad one is refused.
    expect(Object.keys(DEFAULT_PARAMS).sort()).toEqual(['cellCount', 'falloff', 'height', 'impact', 'minEdgeLength', 'width']);
    expect(resolveParams({})).toEqual({ ...DEFAULT_PARAMS });
    for (const bad of [
      { width: -1 },
      { height: 0 },
      { cellCount: 2.5 },
      { cellCount: 0 },
      { cellCount: 401 },
      { falloff: -0.1 },
      { falloff: Number.NaN },
      { impact: { x: 101, y: 1 } },
      { impact: { x: 1 } },
      { minEdgeLength: -1 },
      { cellcount: 10 },
    ]) {
      expect(() => generateBoard(SEED, bad), JSON.stringify(bad)).toThrow(RangeError);
    }
  });

  test('svg dump: one polygon per piece, one line per shared edge, and the impact', async ({ page }) => {
    const root = REPO;
    const svg = execFileSync(process.execPath, ['scripts/ice-breaker-board-svg.mjs', SEED], { cwd: root, encoding: 'utf8' });
    const b = board();
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect(svg.match(/<polygon /g)?.length).toBe(b.pieces.length);
    expect(svg.match(/<line /g)?.length).toBe(b.edges.length);
    expect(svg.match(/<circle /g)?.length).toBe(1);
    // It parses as SVG in the browser under test, with the same counts.
    const parsed = await page.evaluate((text) => {
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
      return {
        error: doc.getElementsByTagName('parsererror').length,
        root: doc.documentElement.localName,
        polygons: doc.getElementsByTagName('polygon').length,
        lines: doc.getElementsByTagName('line').length,
      };
    }, svg);
    expect(parsed).toEqual({ error: 0, root: 'svg', polygons: b.pieces.length, lines: b.edges.length });
    // A seed is text, escaped into the caption.
    const odd = execFileSync(process.execPath, ['scripts/ice-breaker-board-svg.mjs', 'a<b&"c'], { cwd: root, encoding: 'utf8' });
    expect(odd).toContain('a&lt;b&amp;&quot;c');
    expect(odd).not.toContain('a<b');
  });
  test('bounds: every bound resolveParams checks is exported as data, and refused at its edge (#15476)', () => {
    // §3.204 Decision 3: a tool reads a parameter's range from the engine.
    expect(PARAM_BOUNDS).toEqual({
      width: { min: 0, minExclusive: true },
      height: { min: 0, minExclusive: true },
      cellCount: { min: 1, max: 400, whole: true },
      falloff: { min: 0, max: 100 },
      minEdgeLength: { min: 0 },
    });
    const refused = (params: Record<string, unknown>) => {
      try {
        resolveParams(params);
        return 'accepted';
      } catch (err) {
        expect(err).toBeInstanceOf(RangeError);
        return (err as Error).message;
      }
    };
    const cells = 'cellCount must be a whole number from 1 to 400';
    expect(refused({ cellCount: 0 })).toBe(cells);
    expect(refused({ cellCount: 401 })).toBe(cells);
    expect(refused({ cellCount: 2.5 })).toBe(cells);
    expect(refused({ cellCount: 1 })).toBe('accepted');
    expect(refused({ cellCount: 400 })).toBe('accepted');
    const spread = 'falloff must be a number from 0 to 100';
    expect(refused({ falloff: -0.0001 })).toBe(spread);
    expect(refused({ falloff: 100.0001 })).toBe(spread);
    expect(refused({ falloff: 0 })).toBe('accepted');
    expect(refused({ falloff: 100 })).toBe('accepted');
    expect(refused({ width: 0 })).toBe('width must be a positive number');
    expect(refused({ height: -1 })).toBe('height must be a positive number');
    expect(refused({ width: 0.001 })).toBe('accepted');
    expect(refused({ minEdgeLength: -0.5 })).toBe('minEdgeLength must be a number of at least 0');
    expect(refused({ minEdgeLength: 0 })).toBe('accepted');
    expect(refused({ cellCount: '40' })).toBe(cells);
    expect(refused({ width: Number.NaN })).toBe('width must be a positive number');
  });
});
