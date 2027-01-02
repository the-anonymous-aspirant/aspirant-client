// The ten fixed Ice Breaker levels (system_3 #15471).
//
// Everyone plays the same ten boards, so each level's leaderboard compares
// like with like. A level is a seed, board parameters (shatter.js) and rules
// (rules.js); `minMoves` is the fewest moves that win it, proven by solver.js
// and pinned by tests/e2e/ice-breaker-rules.spec.ts.
//
// Boards grow from 12 to 76 pieces and the support threshold rises against
// the average piece (from 0.8 to 2.5 times it), so more crossings need
// mends. Each seed was the first of `floe-<level>-<j>` whose proven minimum
// did not fall below the level before and whose optimal play needs at least
// the level's share of mends (none on level 1, one on level 2, up to four).
//
// Changing any field changes a leaderboard's board: it must be deliberate,
// and the scores recorded against the old board no longer compare.

const level = (n, seed, cellCount, supportArea, minMoves) =>
  Object.freeze({
    level: n,
    seed,
    params: Object.freeze({ cellCount }),
    rules: Object.freeze({ supportArea, mend: 'weight' }),
    minMoves,
  });

export const LEVELS = Object.freeze([
  level(1, 'floe-1-1', 12, 400, 3),
  level(2, 'floe-2-1', 18, 333, 5),
  level(3, 'floe-3-0', 24, 300, 7),
  level(4, 'floe-4-3', 30, 300, 7),
  level(5, 'floe-5-4', 36, 283, 10),
  level(6, 'floe-6-1', 44, 259, 10),
  level(7, 'floe-7-3', 52, 242, 11),
  level(8, 'floe-8-0', 60, 230, 11),
  level(9, 'floe-9-0', 68, 212, 12),
  level(10, 'floe-10-0', 76, 197, 12),
]);

// The leaderboard mode for a fixed level (aspirant-server `game_scores.mode`).
export function levelMode(n) {
  return `level-${n}`;
}

export function getLevel(n) {
  const found = LEVELS.find((l) => l.level === n);
  if (!found) throw new RangeError(`There is no Ice Breaker level ${n}`);
  return found;
}
