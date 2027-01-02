// The Ice Breaker rules (system_3 #15471): support, move, mend, sink, banks.
//
// The penguin starts on the start bank, off the board, and wins by standing
// on a piece that touches the far bank. Each turn it either moves one tile or
// mends one shared edge anywhere on the board; both count as one move. A
// piece holds the penguin when its group's area reaches `supportArea`.
// Moving onto a piece that cannot hold it sinks the penguin, and the level
// restarts from a fresh board.
//
// A mend joins the two pieces of a shared edge into one group. What a group
// means is the `mend` rule:
//   'weight'  the group shares its weight: every piece in it has the group's
//             area for support, but the penguin still moves piece by piece.
//   'tile'    the group is one tile: the penguin stands on the whole group and
//             moves to a neighbouring group in one step.
//
// Group area is always summed over the group's pieces in ascending piece id
// order, so two implementations that sum the same way agree on every support
// test bit for bit (floating-point addition is not associative). A replay on
// the server must sum in this order too.
//
// No DOM, no Vue. The state is a plain object the view reads.

import { SIDE, checkBound } from './shatter.js';

export const MEND_MODES = Object.freeze(['weight', 'tile']);
export const SIDE_NAMES = Object.freeze(['left', 'right', 'top', 'bottom']);

// Every rule parameter the admin view can set, with its default.
//   supportArea  the group area that holds the penguin, in board units²
//   startSide    the board side the start bank lies along
//   goalSide     the board side the far bank lies along
//   mend         'weight' or 'tile', as above
export const DEFAULT_RULES = Object.freeze({
  supportArea: 150,
  startSide: 'left',
  goalSide: 'right',
  mend: 'weight',
});

// Every bound resolveRules checks, as data (system_3 §3.204 Decision 3): a
// number's range in shatter.js's PARAM_BOUNDS shape, or the choices a named
// value may take. startSide and goalSide must also differ.
export const RULE_BOUNDS = Object.freeze({
  supportArea: Object.freeze({ min: 0, minExclusive: true }),
  startSide: Object.freeze({ oneOf: SIDE_NAMES }),
  goalSide: Object.freeze({ oneOf: SIDE_NAMES }),
  mend: Object.freeze({ oneOf: MEND_MODES }),
});

// Where the penguin is before its first move and after a sink.
export const BANK = -1;

const SIDE_LABEL = Object.freeze({ left: SIDE.left, right: SIDE.right, top: SIDE.top, bottom: SIDE.bottom });

export function resolveRules(rules = {}) {
  for (const key of Object.keys(rules)) {
    if (!(key in DEFAULT_RULES)) throw new RangeError(`Unknown Ice Breaker rule: ${key}`);
  }
  const r = { ...DEFAULT_RULES, ...rules };
  checkBound('supportArea', r.supportArea, RULE_BOUNDS.supportArea);
  for (const name of ['startSide', 'goalSide']) {
    if (!RULE_BOUNDS[name].oneOf.includes(r[name])) throw new RangeError(`${name} must be one of ${RULE_BOUNDS[name].oneOf.join(', ')}`);
  }
  if (r.startSide === r.goalSide) throw new RangeError('startSide and goalSide must differ');
  if (!RULE_BOUNDS.mend.oneOf.includes(r.mend)) throw new RangeError(`mend must be one of ${RULE_BOUNDS.mend.oneOf.join(', ')}`);
  return r;
}

// The pieces touching a board side along an edge longer than the board's
// minEdgeLength, the same test that makes two pieces neighbours. Sorted ids.
export function sidePieces(board, sideName) {
  const label = SIDE_LABEL[sideName];
  if (label === undefined) throw new RangeError(`Unknown side: ${sideName}`);
  const min = board.params.minEdgeLength;
  const out = [];
  for (const piece of board.pieces) {
    const poly = piece.polygon;
    for (let k = 0; k < poly.length; k++) {
      if (poly[k].label !== label) continue;
      const b = poly[(k + 1) % poly.length];
      const dx = b.x - poly[k].x;
      const dy = b.y - poly[k].y;
      if (Math.sqrt(dx * dx + dy * dy) > min) {
        out.push(piece.id);
        break;
      }
    }
  }
  return out;
}

// What a game needs about a board, computed once: banks, areas, adjacency.
export function prepareRound(board, rules = {}) {
  const r = resolveRules(rules);
  const n = board.pieces.length;
  const start = sidePieces(board, r.startSide);
  const goal = sidePieces(board, r.goalSide);
  const isStart = new Uint8Array(n);
  const isGoal = new Uint8Array(n);
  for (const i of start) isStart[i] = 1;
  for (const i of goal) isGoal[i] = 1;
  return {
    board,
    rules: r,
    n,
    areas: board.pieces.map((p) => p.area),
    neighbours: board.pieces.map((p) => p.neighbours),
    edges: board.edges.map((e) => [e.a, e.b]),
    isStart,
    isGoal,
    start,
    goal,
  };
}

// Group labels: label[i] is the smallest piece id in i's group.
export function freshLabels(n) {
  return Int32Array.from({ length: n }, (_, i) => i);
}

export function joinLabels(label, a, b) {
  const la = label[a];
  const lb = label[b];
  if (la === lb) return label;
  const keep = la < lb ? la : lb;
  const drop = la < lb ? lb : la;
  const out = Int32Array.from(label);
  for (let i = 0; i < out.length; i++) if (out[i] === drop) out[i] = keep;
  return out;
}

// The group's area, summed in ascending piece id order (see the header).
export function groupArea(round, label, piece) {
  const g = label[piece];
  let sum = 0;
  for (let i = 0; i < round.n; i++) if (label[i] === g) sum += round.areas[i];
  return sum;
}

export function supports(round, label, piece) {
  return groupArea(round, label, piece) >= round.rules.supportArea;
}

// 0 (can hold nothing) to 1 (holds the penguin): the view's blue-to-white.
export function stability(round, label, piece) {
  const s = groupArea(round, label, piece) / round.rules.supportArea;
  return s < 1 ? s : 1;
}

function groupHas(round, label, piece, flags) {
  const g = label[piece];
  for (let i = 0; i < round.n; i++) if (label[i] === g && flags[i]) return true;
  return false;
}

function groupsAdjacent(round, label, a, b) {
  const ga = label[a];
  const gb = label[b];
  for (const [x, y] of round.edges) {
    if ((label[x] === ga && label[y] === gb) || (label[x] === gb && label[y] === ga)) return true;
  }
  return false;
}

// Can the penguin step from `from` (a piece or BANK) onto `to`? Legality
// only: a legal step onto a piece that cannot hold it is a sink.
export function canStep(round, label, from, to) {
  if (!Number.isInteger(to) || to < 0 || to >= round.n) return false;
  if (round.rules.mend === 'tile') {
    if (from === BANK) return groupHas(round, label, to, round.isStart);
    return label[from] !== label[to] && groupsAdjacent(round, label, from, to);
  }
  if (from === BANK) return round.isStart[to] === 1;
  return to !== from && round.neighbours[from].includes(to);
}

export function hasWon(round, label, position) {
  if (position === BANK) return false;
  if (round.rules.mend === 'tile') return groupHas(round, label, position, round.isGoal);
  return round.isGoal[position] === 1;
}

// A playable game. The view calls move() and mend() and reads the fields.
export function createGame(board, rules = {}) {
  const round = prepareRound(board, rules);
  return {
    round,
    label: freshLabels(round.n),
    position: BANK,
    moves: 0,
    log: [],
    sinks: 0,
    won: false,
  };
}

function restart(game) {
  game.label = freshLabels(game.round.n);
  game.position = BANK;
  game.moves = 0;
  game.log = [];
  game.sinks += 1;
}

// Move onto a piece. Returns { ok: false, reason } for an illegal move, with
// nothing changed; otherwise { ok: true, sunk, won }. A sink restarts.
export function move(game, piece) {
  if (game.won) return { ok: false, reason: 'the level is already won' };
  if (!canStep(game.round, game.label, game.position, piece)) return { ok: false, reason: `piece ${piece} is not a step away` };
  if (!supports(game.round, game.label, piece)) {
    restart(game);
    return { ok: true, sunk: true, won: false };
  }
  game.position = piece;
  game.moves += 1;
  game.log.push(`m${piece}`);
  game.won = hasWon(game.round, game.label, piece);
  return { ok: true, sunk: false, won: game.won };
}

// Mend a shared edge, by its id in board.edges. `newlySupported` is true when
// the joined group holds the penguin and neither half did (the chime).
export function mend(game, edgeId) {
  if (game.won) return { ok: false, reason: 'the level is already won' };
  const edge = Number.isInteger(edgeId) ? game.round.edges[edgeId] : undefined;
  if (!edge) return { ok: false, reason: `there is no edge ${edgeId}` };
  const [a, b] = edge;
  if (game.label[a] === game.label[b]) return { ok: false, reason: `edge ${edgeId} is already mended` };
  const before = supports(game.round, game.label, a) || supports(game.round, game.label, b);
  game.label = joinLabels(game.label, a, b);
  game.moves += 1;
  game.log.push(`e${edgeId}`);
  const newlySupported = !before && supports(game.round, game.label, a);
  game.won = hasWon(game.round, game.label, game.position);
  return { ok: true, newlySupported, won: game.won };
}

// Moves as a compact string, e.g. "m3,e12,m7": m<piece> moves, e<edge> mends.
export function serializeMoves(log) {
  return log.join(',');
}

const TOKEN = /^([me])(0|[1-9][0-9]{0,3})$/;

// Reads a move string without throwing. A refusal names the move's position
// and never quotes the submitted text back.
function readMoves(text) {
  if (typeof text !== 'string') return { at: 0, reason: 'moves must be a string' };
  if (text === '') return { steps: [] };
  const tokens = text.split(',');
  const steps = [];
  for (let i = 0; i < tokens.length; i++) {
    const m = TOKEN.exec(tokens[i]);
    if (!m) return { at: i, reason: `move ${i + 1} is not m<piece> or e<edge>` };
    steps.push({ kind: m[1] === 'm' ? 'move' : 'mend', id: Number(m[2]) });
  }
  return { steps };
}

export function parseMoves(text) {
  const read = readMoves(text);
  if (read.steps) return read.steps;
  throw typeof text === 'string' ? new RangeError(read.reason) : new TypeError(read.reason);
}

// Replay a move string from a fresh board. Valid only if every move is legal,
// none sinks, and the last one wins: then `moves` is the score.
export function replay(board, rules, text) {
  const read = readMoves(text);
  if (!read.steps) return { valid: false, at: read.at, reason: read.reason };
  const steps = read.steps;
  const game = createGame(board, rules);
  for (let i = 0; i < steps.length; i++) {
    const { kind, id } = steps[i];
    const res = kind === 'move' ? move(game, id) : mend(game, id);
    if (!res.ok) return { valid: false, at: i, reason: res.reason };
    if (res.sunk) return { valid: false, at: i, reason: `the penguin sank on piece ${id}` };
  }
  if (!game.won) return { valid: false, at: steps.length, reason: 'the moves do not reach the far bank' };
  return { valid: true, moves: game.moves };
}
