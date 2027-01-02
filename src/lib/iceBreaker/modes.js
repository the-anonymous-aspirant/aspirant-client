// Ice Breaker boards by mode (system_3 #15475): one of the ten fixed levels,
// or a random-mode board from a seed the player chose. A mode names one
// leaderboard on aspirant-server (`game_scores.mode`), so the client builds a
// board exactly the way the server's replay does (B2, aspirant-server
// `icebreaker.RoundForMode`): a level's own seed, parameters and rules, or a
// seed at the engine's default parameters and rules. Pure: no DOM, no network.

import { generateBoard } from './board.js';
import { LEVELS, getLevel, levelMode } from './levels.js';
import { DEFAULT_RULES } from './rules.js';
import { solve } from './solver.js';

export const GAME = 'ice_breaker';

// The server's bound on a random-mode seed: "seed-" plus 24 characters fits
// game_scores.mode (varchar(30)). A seed outside it names no board there.
// The pattern and the hint are built from one length, so a tool that shows
// the bound can never disagree with the check (§3.204 Decision 3).
export const SEED_MAX_LENGTH = 24;
export const SEED_PATTERN = new RegExp(`^[A-Za-z0-9_-]{1,${SEED_MAX_LENGTH}}$`);
export const SEED_HINT = `Letters, digits, - and _, up to ${SEED_MAX_LENGTH}`;

// A shown query value is echoed only when it is short digits: a crafted link
// must not put its own sentence on the page (security c102297 on #15474).
const ECHOABLE_LEVEL = /^[0-9]{1,4}$/;

export function queryText(raw) {
  if (raw === undefined || raw === null) return null;
  return Array.isArray(raw) ? String(raw[0] ?? '') : String(raw);
}

// `?level=` as a level number, or null when it names no level.
export function parseLevel(text) {
  if (!/^[0-9]+$/.test(text)) return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= LEVELS.length ? n : null;
}

export function isValidSeed(text) {
  return typeof text === 'string' && SEED_PATTERN.test(text);
}

// The notice for a `?level=` that names no level. Digits are echoed only when
// they are short; any other text is not repeated.
export function unknownLevelNotice(text) {
  return ECHOABLE_LEVEL.test(text)
    ? `There is no level ${text}. Showing level 1.`
    : 'That level does not exist. Showing level 1.';
}

export const BAD_SEED_NOTICE = "That seed can't be played. Showing the levels.";

// What the page shows for a route query: the chooser, a level, or a seed.
// `notice` is set when the query asked for something that does not exist.
export function resolveQuery(query) {
  const levelText = queryText(query.level);
  if (levelText !== null) {
    const n = parseLevel(levelText);
    if (n === null) return { kind: 'level', level: 1, notice: unknownLevelNotice(levelText) };
    return { kind: 'level', level: n, notice: '' };
  }
  const seedText = queryText(query.seed);
  if (seedText !== null) {
    if (!isValidSeed(seedText)) return { kind: 'chooser', notice: BAD_SEED_NOTICE };
    return { kind: 'seed', seed: seedText, notice: '' };
  }
  return { kind: 'chooser', notice: '' };
}

// One playable round: its board, rules, leaderboard mode, label and the
// fewest moves that win it (a level's proven minimum; a seed's, solved here).
export function roundForLevel(n) {
  const level = getLevel(n);
  return {
    kind: 'level',
    mode: levelMode(n),
    label: `Level ${n}`,
    board: generateBoard(level.seed, level.params),
    rules: level.rules,
    fewestMoves: level.minMoves,
    level: n,
  };
}

export function roundForSeed(seed) {
  const board = generateBoard(seed);
  const solved = solve(board, DEFAULT_RULES);
  return {
    kind: 'seed',
    mode: `seed-${seed}`,
    label: `Seed ${seed}`,
    board,
    rules: DEFAULT_RULES,
    fewestMoves: solved.solved ? solved.minMoves : 0,
    // Only a proven dead end counts; a solver that gave up still plays
    // (design ack c102318 on #15475, point 5).
    unwinnable: solved.reason === 'unsolvable',
    seed,
  };
}

// Whether a seed's board has no way across at all, proven by the solver.
export function seedIsUnwinnable(seed) {
  return solve(generateBoard(seed), DEFAULT_RULES).reason === 'unsolvable';
}

const SEED_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

// A fresh 8-character seed with a way across. `random` returns a value in
// [0, 1); the page passes one backed by crypto.getRandomValues.
export function randomSeed(random = Math.random, tries = 20) {
  let seed = '';
  for (let t = 0; t < tries; t++) {
    seed = '';
    for (let i = 0; i < 8; i++) seed += SEED_ALPHABET[Math.floor(random() * SEED_ALPHABET.length)];
    if (solve(generateBoard(seed), DEFAULT_RULES).solved) return seed;
  }
  return seed;
}

export function cryptoRandom() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] / 2 ** 32;
}

// The body of POST /api/games/scores for a win. The server replays `moves`
// on the mode's board and records `score` only if they win in exactly that
// many moves (B2). `metadata` is always sent, empty: an absent one fails on
// Postgres (system_3 #15545), and the leaderboard read returns it to every
// player, so it must not carry the move list (that would publish solutions).
export function scorePayload(mode, win) {
  return {
    game: GAME,
    mode,
    score: win.moves,
    moves: win.log,
    metadata: {},
  };
}

// The leaderboard read for one mode, fewest moves first (B1).
export function leaderboardPath(mode, pageSize = 10) {
  const q = new URLSearchParams({ game: GAME, mode, page_size: String(pageSize) });
  return `/api/games/scores?${q.toString()}`;
}
