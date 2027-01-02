// The Ice Breaker solver (system_3 #15471): the fewest moves that win a round.
//
// A* over game states: the penguin's position and the board's grouping. Three
// facts keep the search small without losing the optimum.
//
//   1. A mend never hurts: a coarser grouping holds at least as much as a
//      finer one. So a mend can always wait until just before the step that
//      needs it, and the solver mends only to make the piece it steps onto
//      next hold the penguin. It joins that piece's group to neighbouring
//      groups until the joined group holds, then steps: one action, costing
//      the mends plus the step. (Under the 'tile' rule it may also mend onto
//      the penguin's own group, which is itself a step towards the far bank.)
//   2. Those join sets are enumerated lazily, one size at a time: the sets
//      needing k mends are built only when the search reaches their cost.
//   3. The heuristic never overestimates and is consistent. Under 'weight' it
//      is the hop distance to the far bank; under 'tile' the same distance
//      with a step inside one group free. So the first winning state taken
//      off the queue is optimal.
//
// `maxStates` and MAX_SOLVER_WORK bound the work; a round that needs more
// gives up with reason 'state-bound' instead of hanging the page.

import { BANK, canStep, freshLabels, hasWon, joinLabels, prepareRound, supports } from './rules.js';

export const DEFAULT_MAX_STATES = 200000;

// A second bound, on states explored times pieces. Each explored state keeps
// its group graph alive in the queue, so memory per state grows with the
// board: at 100 pieces 12,619 explored states held 345 MiB (system_3 #15476).
// A count alone would let a 400-piece board exhaust a tab. Levels 1-10 peak
// at 1,301 x 60 = 78,060, far below this.
export const MAX_SOLVER_WORK = 1000000;

function stateKey(pos, label) {
  let key = String(pos);
  for (let i = 0; i < label.length; i++) if (label[i] !== i) key += `,${i}>${label[i]}`;
  return key;
}

// Hop distance from each piece to the nearest far-bank piece (Infinity if cut off).
function hopDistances(round) {
  const dist = new Array(round.n).fill(Infinity);
  const queue = [];
  for (const g of round.goal) {
    dist[g] = 0;
    queue.push(g);
  }
  for (let h = 0; h < queue.length; h++) {
    const x = queue[h];
    for (const y of round.neighbours[x]) {
      if (dist[y] === Infinity) {
        dist[y] = dist[x] + 1;
        queue.push(y);
      }
    }
  }
  return dist;
}

// The 'tile' distance: a step between two pieces of one group costs nothing.
// Label-correcting search; converges because every weight is 0 or 1.
function groupAwareDistances(round, label) {
  const dist = new Array(round.n).fill(Infinity);
  const queue = [];
  for (const g of round.goal) {
    dist[g] = 0;
    queue.push(g);
  }
  for (let head = 0; head < queue.length; head++) {
    const x = queue[head];
    for (const y of round.neighbours[x]) {
      const d = dist[x] + (label[x] === label[y] ? 0 : 1);
      if (d < dist[y]) {
        dist[y] = d;
        queue.push(y);
      }
    }
  }
  return dist;
}

function heuristic(round, label, pos, hops) {
  const tile = round.rules.mend === 'tile';
  const dist = tile ? groupAwareDistances(round, label) : hops;
  if (pos === BANK) {
    let best = Infinity;
    for (const s of round.start) if (dist[s] < best) best = dist[s];
    return best + 1;
  }
  if (!tile) return dist[pos];
  // Under 'tile' the penguin stands on its whole group.
  let best = Infinity;
  for (let i = 0; i < round.n; i++) if (label[i] === label[pos] && dist[i] < best) best = dist[i];
  return best;
}

// Group adjacency under a labelling, with the lowest edge id joining each pair.
function groupGraph(round, label) {
  const adj = new Map();
  const via = new Map();
  for (let e = 0; e < round.edges.length; e++) {
    const [a, b] = round.edges[e];
    const ga = label[a];
    const gb = label[b];
    if (ga === gb) continue;
    for (const [x, y] of [[ga, gb], [gb, ga]]) {
      if (!adj.has(x)) adj.set(x, new Set());
      adj.get(x).add(y);
      const k = x * round.n + y;
      if (!via.has(k)) via.set(k, e);
    }
  }
  const sorted = new Map();
  for (const [g, set] of adj) sorted.set(g, [...set].sort((x, y) => x - y));
  return { adj: sorted, via };
}

// The area of a union of groups, summed in ascending piece id order, exactly
// as rules.groupArea sums the joined group.
function unionArea(round, label, groups) {
  let sum = 0;
  for (let i = 0; i < round.n; i++) if (groups.has(label[i])) sum += round.areas[i];
  return sum;
}

// Every connected set of `size` groups that contains `root`, holds the
// penguin, and held nothing before its last group joined. Each set once
// (include/exclude over a frontier). `budget.left` caps the calls made.
function joinSets(round, label, graph, root, size, budget) {
  const T = round.rules.supportArea;
  const out = [];
  const rec = (members, frontier, banned) => {
    if (--budget.left < 0) return;
    const held = unionArea(round, label, members) >= T;
    if (members.size === size) {
      if (held) out.push([...members]);
      return;
    }
    if (held || frontier.length === 0) return;
    const [v, ...rest] = frontier;
    const grown = new Set(members).add(v);
    const next = rest.slice();
    for (const u of graph.adj.get(v) ?? []) {
      if (!grown.has(u) && !banned.has(u) && !next.includes(u)) next.push(u);
    }
    rec(grown, next, banned);
    rec(members, rest, new Set(banned).add(v));
  };
  rec(new Set([root]), (graph.adj.get(root) ?? []).slice(), new Set());
  return out;
}

// Join a set of groups along a spanning tree (breadth first from the first
// group, lowest edge ids), returning the new labelling and the mend tokens.
function joinAlongTree(round, label, graph, groups) {
  const inSet = new Set(groups);
  const seen = new Set([groups[0]]);
  const queue = [groups[0]];
  const tokens = [];
  let next = label;
  for (let h = 0; h < queue.length; h++) {
    const g = queue[h];
    for (const u of graph.adj.get(g) ?? []) {
      if (!inSet.has(u) || seen.has(u)) continue;
      seen.add(u);
      queue.push(u);
      const e = graph.via.get(g * round.n + u);
      const [a, b] = round.edges[e];
      next = joinLabels(next, a, b);
      tokens.push(`e${e}`);
    }
  }
  return { label: next, tokens };
}

// The pieces (one per group under 'tile') the penguin could step onto.
function stepTargets(round, label, pos) {
  if (round.rules.mend !== 'tile') return pos === BANK ? round.start.slice() : round.neighbours[pos].slice();
  const out = [];
  const seen = new Set();
  for (let q = 0; q < round.n; q++) {
    if (seen.has(label[q])) continue;
    if (canStep(round, label, pos, q)) {
      seen.add(label[q]);
      out.push(label[q]);
    }
  }
  return out;
}

// Solve a round. Returns { solved: true, minMoves, moves, explored } with an
// optimal move string, or { solved: false, reason, explored } where reason is
// 'unsolvable' (no sequence wins) or 'state-bound' (gave up at maxStates).
export function solve(board, rules = {}, { maxStates = DEFAULT_MAX_STATES } = {}) {
  const round = prepareRound(board, rules);
  const tile = round.rules.mend === 'tile';
  const hops = hopDistances(round);
  const startLabel = freshLabels(round.n);
  const h0 = heuristic(round, startLabel, BANK, hops);
  if (h0 === Infinity) return { solved: false, reason: 'unsolvable', explored: 0 };

  const best = new Map([[stateKey(BANK, startLabel), 0]]);
  const buckets = [];
  let current = h0;
  // Never below the bucket being drained: an item there would be skipped.
  const push = (item, f) => (buckets[f > current ? f : current] ??= []).push(item);
  // The least f any child of a join item of size k can have: its cost, plus
  // the target's hop distance under 'weight'; under 'tile', also no less than
  // the parent's own f (the heuristic is consistent).
  const joinFloor = (node, fNode, q, k) => (tile ? Math.max(fNode, node.g + k + 1) : node.g + k + 1 + hops[q]);
  const budget = { left: maxStates * 20 };
  let explored = 0;

  // Record a reached state; false if it is no better than one already seen.
  const reach = (from, pos, label, cost, tokens) => {
    const g = from.g + cost;
    const key = stateKey(pos, label);
    const seen = best.get(key);
    if (seen !== undefined && seen <= g) return;
    const h = heuristic(round, label, pos, hops);
    if (h === Infinity) return;
    best.set(key, g);
    push({ node: { pos, label, g, prev: from, tokens } }, g + h);
  };
  const stale = (node) => best.get(stateKey(node.pos, node.label)) < node.g;

  push({ node: { pos: BANK, label: startLabel, g: 0, prev: null, tokens: [] } }, h0);
  for (let f = h0; f < buckets.length; f++) {
    current = f;
    const bucket = buckets[f];
    while (bucket && bucket.length) {
      const item = bucket.pop();
      if (++explored > maxStates || explored * round.n > MAX_SOLVER_WORK || budget.left < 0) {
        return { solved: false, reason: 'state-bound', explored };
      }

      if (item.join) {
        // Expand one size of join sets for one target, then queue the next size.
        const { node, fNode, q, k, graph } = item.join;
        if (stale(node)) continue;
        const sets = joinSets(round, node.label, graph, node.label[q], k + 1, budget);
        for (const groups of sets) {
          const joined = joinAlongTree(round, node.label, graph, groups);
          reach(node, q, joined.label, k + 1, [...joined.tokens, `m${q}`]);
        }
        if (k + 1 < round.n) push({ join: { node, fNode, q, k: k + 1, graph } }, joinFloor(node, fNode, q, k + 1));
        continue;
      }

      const { node } = item;
      if (stale(node)) continue;
      if (hasWon(round, node.label, node.pos)) {
        const path = [];
        for (let n = node; n.prev; n = n.prev) path.push(n.tokens.join(','));
        path.reverse();
        return { solved: true, minMoves: node.g, moves: path.join(','), explored };
      }
      const graph = groupGraph(round, node.label);
      for (const q of stepTargets(round, node.label, node.pos)) {
        if (supports(round, node.label, q)) {
          reach(node, q, node.label, 1, [`m${q}`]);
        } else {
          const floor = joinFloor(node, f, q, 1);
          if (floor !== Infinity) push({ join: { node, fNode: f, q, k: 1, graph } }, floor);
        }
      }
      if (tile && node.pos !== BANK) {
        // Mending a neighbour onto the penguin's own group.
        for (const u of graph.adj.get(node.label[node.pos]) ?? []) {
          const e = graph.via.get(node.label[node.pos] * round.n + u);
          const [a, b] = round.edges[e];
          reach(node, node.pos, joinLabels(node.label, a, b), 1, [`e${e}`]);
        }
      }
    }
  }
  return { solved: false, reason: 'unsolvable', explored };
}
