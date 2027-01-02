// The Ice Breaker solver off the page's thread, for the admin console
// (system_3 #15476). A large board can take seconds to solve, and the page
// must keep answering meanwhile. The console ends this worker on a new board,
// when it leaves, and when its time budget runs out. The solver runs at its
// own fixed bounds: no value from the page reaches them (security c101788).

import { generateBoard } from './board.js';
import { solve } from './solver.js';

self.onmessage = (event) => {
  const { seed, params, rules } = event.data;
  try {
    const r = solve(generateBoard(seed, params), rules);
    self.postMessage({ solved: r.solved, minMoves: r.minMoves ?? 0, reason: r.reason ?? '', moves: r.moves ?? '' });
  } catch (err) {
    // The page shows only that the solver failed; the fault's text is for the console.
    console.error('Ice Breaker solver failed', err);
    self.postMessage({ solved: false, minMoves: 0, reason: 'error' });
  }
};
