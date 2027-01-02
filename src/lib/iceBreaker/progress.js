// A player's Ice Breaker progress on this device (system_3 #15475): the best
// move count they have won each fixed level in. Kept in localStorage, so it is
// per browser; the leaderboards on aspirant-server are the shared record.

export const PROGRESS_KEY = 'ice_breaker_progress';

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

// { [level]: bestMoves }, ignoring anything malformed.
export function readProgress() {
  const store = storage();
  if (!store) return {};
  let parsed;
  try {
    parsed = JSON.parse(store.getItem(PROGRESS_KEY) || '{}');
  } catch {
    return {};
  }
  const out = {};
  if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed)) {
      if (/^[0-9]+$/.test(k) && Number.isInteger(v) && v > 0) out[k] = v;
    }
  }
  return out;
}

// Records a win on a level; keeps the lower of the old and new best.
export function recordWin(level, moves) {
  const progress = readProgress();
  const key = String(level);
  if (!(progress[key] <= moves)) progress[key] = moves;
  const store = storage();
  if (store) {
    try {
      store.setItem(PROGRESS_KEY, JSON.stringify(progress));
    } catch {
      // A full or blocked store only loses the local record.
    }
  }
  return progress;
}
