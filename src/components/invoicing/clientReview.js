// What the Clients tab offers for review (system_3 #11507, epic #11497 item 5;
// Design ack c71154): pairs of clients that look like the same person, and
// clients that look like a card payment or an online service. It only points.
// Nothing here merges, renames or deletes: the owner opens a row and acts.
import { lookAlikePairs, looksLikeCardPaymentOrService } from './payerMatch.js';
import { labelOf } from './clientLabels.js';

// The guesses the owner has cleared, kept in this browser only, like the line
// categories (lineCategories.js). Not zir book: nothing is sent to the server.
const KEY = 'invoicing.clientReview.v1';

export const pairKey = (a, b) => `${Math.min(a.id, b.id)}-${Math.max(a.id, b.id)}`;

export function loadDismissed() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) || '{}');
    return {
      pairs: Array.isArray(parsed.pairs) ? parsed.pairs.filter((k) => typeof k === 'string') : [],
      cards: Array.isArray(parsed.cards) ? parsed.cards.filter((id) => Number.isInteger(id)) : [],
    };
  } catch {
    // Storage blocked or its content unreadable: nothing was cleared.
    return { pairs: [], cards: [] };
  }
}

// False when the browser would not keep it; the flag is then cleared for this
// visit only.
export function saveDismissed(dismissed) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(dismissed));
    return true;
  } catch {
    return false;
  }
}

// `{ pairs, cardLike, ids, others }` for a client book and the cleared
// guesses: `pairs` as [a, b]; `cardLike` as clients; `ids` every client
// involved; `others` maps a client id to the clients it looks like.
export function reviewOf(clients, dismissed) {
  const cleared = new Set(dismissed.pairs);
  const real = new Set(dismissed.cards);
  const pairs = lookAlikePairs(clients).filter(([a, b]) => !cleared.has(pairKey(a, b)));
  const cardLike = clients.filter((c) => looksLikeCardPaymentOrService(c.name) && !real.has(c.id));
  const ids = new Set(cardLike.map((c) => c.id));
  const others = new Map();
  for (const [a, b] of pairs) {
    ids.add(a.id);
    ids.add(b.id);
    others.set(a.id, [...(others.get(a.id) || []), b]);
    others.set(b.id, [...(others.get(b.id) || []), a]);
  }
  return { pairs, cardLike, ids, others };
}

// The line's sentences, look-alikes first. One case is named; several are
// counted, so the line stays one line. A namesake is written by its label
// (`labels`, from clientLabels; system_3 #12393-B1).
export function reviewSentences(review, labels) {
  const out = [];
  const p = review.pairs.length;
  if (p === 1) out.push(`2 clients look like the same person: ${labelOf(review.pairs[0][0], labels)} and ${labelOf(review.pairs[0][1], labels)}.`);
  else if (p > 1) out.push(`${p} pairs of clients look like the same person.`);
  const c = review.cardLike.length;
  if (c === 1) out.push(`1 client looks like a card payment or an online service: ${labelOf(review.cardLike[0], labels)}.`);
  else if (c > 1) out.push(`${c} clients look like card payments or online services.`);
  return out;
}

// How many flags are hidden on this device that would show now (system_3
// #12325 ruling 1): the pairs and card flags of the book with nothing hidden,
// less those shown. A stored key that no longer matches a flag (a client
// deleted, or renamed apart) is not counted: an action that would bring
// nothing back is not drawn (§3.133 Decision 5).
export function hiddenFlagCount(clients, dismissed) {
  const all = reviewOf(clients, { pairs: [], cards: [] });
  const shown = reviewOf(clients, dismissed);
  return all.pairs.length - shown.pairs.length + (all.cardLike.length - shown.cardLike.length);
}

// The action that shows them again, naming the store (§3.133 Decision 4;
// wording settled in #12315).
export function hiddenFlagsAction(n) {
  return n === 1 ? 'Show 1 flag hidden on this device' : `Show ${n} flags hidden on this device`;
}

// Nothing hidden: what the action saves.
export const NOTHING_DISMISSED = Object.freeze({ pairs: [], cards: [] });
