// The Ice Breaker board: pieces and their adjacency graph (system_3 #15408).
//
// A piece is one shattered cell: its polygon, its area (shoelace) and its
// centroid. Two pieces are neighbours when they share an edge longer than
// params.minEdgeLength. Each shared edge is listed once, in `edges`: it is
// the thing a later mend acts on. No rules live here.

import { shatter } from './shatter.js';

// Signed area: positive for a counter-clockwise polygon (y up).
export function polygonArea(poly) {
  let twice = 0;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % poly.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return twice / 2;
}

export function polygonCentroid(poly) {
  let twice = 0;
  let cx = 0;
  let cy = 0;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % poly.length];
    const cross = a.x * b.y - b.x * a.y;
    twice += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  return { x: cx / (3 * twice), y: cy / (3 * twice) };
}

// The edges of piece i that its neighbours' bisectors made, by neighbour.
function bisectorEdges(cell) {
  const byNeighbour = new Map();
  for (let k = 0; k < cell.length; k++) {
    const a = cell[k];
    if (a.label < 0) continue;
    const b = cell[(k + 1) % cell.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    byNeighbour.set(a.label, { from: { x: a.x, y: a.y }, to: { x: b.x, y: b.y }, length: Math.sqrt(dx * dx + dy * dy) });
  }
  return byNeighbour;
}

export function generateBoard(seed, params = {}) {
  const { params: p, impact, sites, cells } = shatter(seed, params);
  const sides = cells.map(bisectorEdges);
  const edges = [];
  const neighbours = cells.map(() => []);
  for (let a = 0; a < cells.length; a++) {
    for (const [b, mine] of sides[a]) {
      if (b < a) continue;
      // A shared edge must be seen from both sides; its length is the shorter
      // of the two, so the relation is symmetric by construction.
      const theirs = sides[b].get(a);
      const length = theirs ? Math.min(mine.length, theirs.length) : 0;
      if (!(length > p.minEdgeLength)) continue;
      edges.push({ id: edges.length, a, b, from: mine.from, to: mine.to, length });
      neighbours[a].push(b);
      neighbours[b].push(a);
    }
  }
  const pieces = cells.map((cell, id) => ({
    id,
    site: sites[id],
    // Each vertex carries the label of the edge that leaves it: a board side
    // (< 0, see SIDE in shatter.js) or the neighbouring piece's id.
    polygon: cell.map(({ x, y, label }) => ({ x, y, label })),
    area: polygonArea(cell),
    centroid: polygonCentroid(cell),
    neighbours: neighbours[id].slice().sort((x, y) => x - y),
  }));
  return { seed: String(seed), params: p, width: p.width, height: p.height, impact, pieces, edges };
}

// A canonical string for a board. JSON number formatting is fixed by the
// language spec, so equal boards give equal strings in every engine.
export function serializeBoard(board) {
  return JSON.stringify(board);
}
