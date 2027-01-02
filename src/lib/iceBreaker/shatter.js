// The Ice Breaker shatter generator (system_3 #15408).
//
// A snowball hits a W x H sheet of ice and cracks it into Voronoi cells,
// densest near the impact. The same seed and parameters give the same cells,
// bit for bit, in every JavaScript engine: the geometry here uses only
// + - * / (no Math.pow, no trig, not even Math.sqrt), which IEEE-754 rounds
// exactly the same way everywhere. Math.sin and Math.cos are not so pinned.
//
// No DOM, no Vue, no game rules: see board.js for pieces and their graph.

import { createRng } from './rng.js';

// Every parameter the admin view can set, with its default. Board units are
// abstract; the view scales them.
//   width, height  the board, in units
//   cellCount      how many pieces the ice breaks into
//   falloff        how strongly pieces crowd the impact: 0 spreads them
//                  evenly; at f, a site at the far corner is kept 1 / (1 + f)
//                  as often as one at the impact
//   impact         { x, y } on the board, or null to draw it from the seed
//   minEdgeLength  two pieces are neighbours only if they share an edge
//                  longer than this (board.js)
export const DEFAULT_PARAMS = Object.freeze({
  width: 100,
  height: 60,
  cellCount: 40,
  falloff: 6,
  impact: null,
  minEdgeLength: 1,
});

export const LIMITS = Object.freeze({
  maxCellCount: 400,
  maxFalloff: 100,
});

// Every bound resolveParams checks, as data, so a tool can show a parameter's
// range without copying a literal (system_3 §3.204 Decision 3). `min` and
// `max` are inclusive unless `minExclusive`; `whole` asks for an integer. The
// impact point is bounded by the board itself (0..width, 0..height).
export const PARAM_BOUNDS = Object.freeze({
  width: Object.freeze({ min: 0, minExclusive: true }),
  height: Object.freeze({ min: 0, minExclusive: true }),
  cellCount: Object.freeze({ min: 1, max: LIMITS.maxCellCount, whole: true }),
  falloff: Object.freeze({ min: 0, max: LIMITS.maxFalloff }),
  minEdgeLength: Object.freeze({ min: 0 }),
});

// The refusal for a value outside `bound`, in one wording per bound shape.
export function boundMessage(name, bound) {
  if (bound.max !== undefined) {
    return `${name} must be a ${bound.whole ? 'whole number' : 'number'} from ${bound.min} to ${bound.max}`;
  }
  if (bound.minExclusive && bound.min === 0) return `${name} must be a positive number`;
  return `${name} must be a number of at least ${bound.min}`;
}

export function withinBound(value, bound) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (bound.whole && !Number.isInteger(value)) return false;
  if (bound.minExclusive ? value <= bound.min : value < bound.min) return false;
  return bound.max === undefined || value <= bound.max;
}

export function checkBound(name, value, bound) {
  if (!withinBound(value, bound)) throw new RangeError(boundMessage(name, bound));
}

// Labels of the board's four sides, as edge labels. A non-negative label is
// the index of the neighbouring site whose bisector made the edge.
export const SIDE = Object.freeze({ bottom: -1, right: -2, top: -3, left: -4 });

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function resolveParams(params = {}) {
  for (const key of Object.keys(params)) {
    if (!(key in DEFAULT_PARAMS)) throw new RangeError(`Unknown Ice Breaker parameter: ${key}`);
  }
  const p = { ...DEFAULT_PARAMS, ...params };
  checkBound('width', p.width, PARAM_BOUNDS.width);
  checkBound('height', p.height, PARAM_BOUNDS.height);
  checkBound('cellCount', p.cellCount, PARAM_BOUNDS.cellCount);
  checkBound('falloff', p.falloff, PARAM_BOUNDS.falloff);
  if (p.impact !== null) {
    const { x, y } = p.impact ?? {};
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || x < 0 || x > p.width || y < 0 || y > p.height) {
      throw new RangeError('impact must be null or a point { x, y } on the board');
    }
    p.impact = { x, y };
  }
  checkBound('minEdgeLength', p.minEdgeLength, PARAM_BOUNDS.minEdgeLength);
  return p;
}

// Clip a convex polygon to the half-plane nx*x + ny*y <= c (Sutherland-Hodgman).
// Each vertex carries the label of the edge that leaves it. The part of the
// clip line that becomes an edge is labelled `label`.
export function clipHalfPlane(poly, nx, ny, c, label) {
  const out = [];
  const n = poly.length;
  for (let k = 0; k < n; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % n];
    const fa = nx * a.x + ny * a.y - c;
    const fb = nx * b.x + ny * b.y - c;
    const aIn = fa <= 0;
    const bIn = fb <= 0;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const t = fa / (fa - fb);
      const q = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      // Leaving: the new edge runs along the clip line. Entering: it is the
      // rest of the edge a -> b.
      out.push({ ...q, label: aIn ? label : a.label });
    }
  }
  return out;
}

// Drop a vertex that starts a (near) zero-length edge; the edge into it then
// ends at the next vertex, which is the same point.
function dropShortEdges(poly, eps2) {
  let cur = poly;
  let changed = true;
  while (changed && cur.length > 2) {
    changed = false;
    for (let k = 0; k < cur.length; k++) {
      const a = cur[k];
      const b = cur[(k + 1) % cur.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (dx * dx + dy * dy <= eps2) {
        cur = cur.slice(0, k).concat(cur.slice(k + 1));
        changed = true;
        break;
      }
    }
  }
  return cur;
}

function drawImpact(rng, p) {
  if (p.impact) return { x: p.impact.x, y: p.impact.y };
  // Drawn into the middle 60% of each side, so the cracks have room to run.
  return { x: p.width * (0.2 + 0.6 * rng()), y: p.height * (0.2 + 0.6 * rng()) };
}

function drawSites(rng, p, impact) {
  const { width: W, height: H, cellCount, falloff } = p;
  const diag2 = W * W + H * H;
  const spacing = 1e-3 * (W < H ? W : H);
  const spacing2 = spacing * spacing;
  const sites = [];
  const maxAttempts = cellCount * 10000;
  for (let attempt = 0; sites.length < cellCount; attempt++) {
    if (attempt >= maxAttempts) throw new RangeError('could not place the pieces; lower cellCount or falloff');
    const x = rng() * W;
    const y = rng() * H;
    const dx = x - impact.x;
    const dy = y - impact.y;
    const keep = 1 / (1 + (falloff * (dx * dx + dy * dy)) / diag2);
    if (rng() >= keep) continue;
    let crowded = false;
    for (const s of sites) {
      const sx = s.x - x;
      const sy = s.y - y;
      if (sx * sx + sy * sy < spacing2) {
        crowded = true;
        break;
      }
    }
    if (!crowded) sites.push({ x, y });
  }
  return sites;
}

// Shatter the board: the impact, the sites, and one convex cell per site.
// Cells are arrays of { x, y, label } vertices, counter-clockwise with y up.
export function shatter(seed, params = {}) {
  const p = resolveParams(params);
  const rng = createRng(seed);
  const impact = drawImpact(rng, p);
  const sites = drawSites(rng, p, impact);
  const { width: W, height: H } = p;
  const scale = W > H ? W : H;
  const eps = 1e-9 * scale;
  const eps2 = eps * eps;
  const cells = sites.map((si, i) => {
    let poly = [
      { x: 0, y: 0, label: SIDE.bottom },
      { x: W, y: 0, label: SIDE.right },
      { x: W, y: H, label: SIDE.top },
      { x: 0, y: H, label: SIDE.left },
    ];
    for (let j = 0; j < sites.length; j++) {
      if (j === i) continue;
      const sj = sites[j];
      // Nearer si than sj: 2 p.(sj - si) <= |sj|^2 - |si|^2.
      const nx = sj.x - si.x;
      const ny = sj.y - si.y;
      const c = (sj.x * sj.x + sj.y * sj.y - (si.x * si.x + si.y * si.y)) / 2;
      poly = dropShortEdges(clipHalfPlane(poly, nx, ny, c, j), eps2);
      if (poly.length < 3) throw new Error(`Ice Breaker: piece ${i} vanished while clipping`);
    }
    return poly;
  });
  return { params: p, impact, sites, cells };
}
