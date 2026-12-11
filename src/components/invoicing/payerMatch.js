import { readAlike } from './clientLabels.js';

// "The same" and "close" (design_agent c65348 on #10539, §3.142 Decision 4,
// amended by system_3 #12360): defined once, for every surface that compares
// a payer's name with the client book (hand entry, "Add payers", the Clients
// look-alike line, the suggestion lists). aspirant-server's
// normalisePayerName is the same words form, and both sides run one table of
// pairs: tests/e2e/fixtures/payer_match_pairs.json here and a copy beside the
// server's test. Change both together.
//
// Combining diacritical marks (U+0300-U+036F), the range NFD splits an
// accented letter into: the base letter plus one of these, and no other mark
// (marks outside it are letters in other scripts). Built from code points,
// not a literal escape in source, so the range is unambiguous however this
// file is viewed or re-saved.
const COMBINING_MARKS = new RegExp(`[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`, 'g');
// The apostrophes, taken out: ' ’ ‘ ´ ` ʼ ′ (U+0027, U+2019, U+2018,
// U+00B4, U+0060, U+02BC, U+2032).
const APOSTROPHE_MARKS = new RegExp(`[${[0x27, 0x2019, 0x2018, 0xb4, 0x60, 0x2bc, 0x2032].map((c) => String.fromCharCode(c)).join('')}]`, 'g');
// Read as a space in the words form: the full stop, the comma and the
// hyphens - ‐ ‑ – — (U+002D, U+2010, U+2011, U+2013, U+2014).
const SPACER_MARKS = new RegExp(`[.,\\${[0x2d, 0x2010, 0x2011, 0x2013, 0x2014].map((c) => String.fromCharCode(c)).join('')}]`, 'g');

function folded(name) {
  return (name || '')
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(APOSTROPHE_MARKS, '');
}

// The words form (#12360 ruling 1): "Anna-Lena Schmidt" gives
// "anna lena schmidt", "O'Neil" gives "oneil", "A.B. Co" gives "a b co".
export function wordsForm(name) {
  return folded(name).replace(SPACER_MARKS, ' ').replace(/\s+/g, ' ').trim();
}

// The letters form: the words form with its spaces taken out.
export function lettersForm(name) {
  return wordsForm(name).replace(/ /g, '');
}

// Every mark taken out and the spaces kept: the form the client compared
// before #12360. The word cases are tried on it too, so that a pair that was
// close stays close.
function fusedForm(name) {
  return folded(name).replace(SPACER_MARKS, '').replace(/\s+/g, ' ').trim();
}

// Kept for its callers: a name's words form.
export const normalizeName = wordsForm;

// Decision 2's "contains", on the letters form (#12360 ruling 7): "anna l"
// lists "Anna-Lena Schmidt". A text whose letters form is empty, as an empty
// field, lists every name. One definition for every list that narrows by a
// name as ze types: "Paid by", the payers dialog and the Clients search
// (system_3 #12285).
export function nameContains(name, typed) {
  const q = lettersForm(typed);
  return !q || lettersForm(name).includes(q);
}

function wordsOf(form) {
  return form.split(' ').filter(Boolean);
}

// (a) the same words in another order ("Esempio Mara").
function sameWordsAnyOrder(aWords, bWords) {
  if (aWords.length === 0 || aWords.length !== bWords.length) return false;
  const a = [...aWords].sort();
  const b = [...bWords].sort();
  return a.every((w, i) => w === b[i]);
}

// (b) each word of the shorter name is the start of the word in the same
// place in the longer one, and at least one word of two-or-more letters
// matches whole ("Mara E." and "M. Esempio" are both close to "Mara
// Esempio"). "Shorter" is by the number of characters in the form.
function closeByPrefix(aWords, bWords, aLen, bLen) {
  const [shortWords, longWords] = aLen <= bLen ? [aWords, bWords] : [bWords, aWords];
  if (shortWords.length === 0 || shortWords.length > longWords.length) return false;
  let wholeMatch = false;
  for (let i = 0; i < shortWords.length; i += 1) {
    const s = shortWords[i];
    const l = longWords[i];
    if (!l || !l.startsWith(s)) return false;
    if (s.length >= 2 && s === l) wholeMatch = true;
  }
  return wholeMatch;
}

// (d) the first word and the last word are the same, and the longer name has
// extra words between them ("Renée Fittizio" and "Renee Carla Fittizio":
// system_3 #11507, Design ack c71154, amending §3.142 Decision 4). A middle
// name the shorter one does carry must be among the longer one's, in order,
// so "Ana Clara Beispiel" is not close to "Ana Maria Lucia Beispiel". A shared
// first name alone is still not a match: the last word must match too.
function closeByMiddleWords(aWords, bWords) {
  const [shortWords, longWords] = aWords.length <= bWords.length ? [aWords, bWords] : [bWords, aWords];
  if (shortWords.length < 2 || longWords.length <= shortWords.length) return false;
  if (shortWords[0] !== longWords[0]) return false;
  if (shortWords[shortWords.length - 1] !== longWords[longWords.length - 1]) return false;
  let at = 1;
  for (const word of shortWords.slice(1, -1)) {
    at = longWords.indexOf(word, at);
    if (at < 1 || at >= longWords.length - 1) return false;
    at += 1;
  }
  return true;
}

// Plain Levenshtein edit distance (insert, delete, substitute), used by (c)
// and to rank close candidates "closest first".
export function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

// The same: the words forms are equal and not empty. Nothing is asked.
export function namesAreSame(a, b) {
  const wa = wordsForm(a);
  return !!wa && wa === wordsForm(b);
}

// Which case of #12360 ruling 3 makes two names close, or '' when none does
// (and when they are the same, or either is empty):
//   'e' the letters forms are equal: they differ only in their spaces and
//       marks ("O Neil" and "O'Neil");
//   'a', 'b', 'd' the word cases, tried on the words forms and then on the
//       forms with every mark taken out;
//   'c' both letters forms are 6 characters or more, at most 2 edits apart.
export function closeCase(a, b) {
  const wa = wordsForm(a);
  const wb = wordsForm(b);
  if (!wa || !wb || wa === wb) return '';
  const la = wa.replace(/ /g, '');
  const lb = wb.replace(/ /g, '');
  if (la && la === lb) return 'e';
  for (const [x, y] of [[wa, wb], [fusedForm(a), fusedForm(b)]]) {
    const aw = wordsOf(x);
    const bw = wordsOf(y);
    if (sameWordsAnyOrder(aw, bw)) return 'a';
    if (closeByPrefix(aw, bw, x.length, y.length)) return 'b';
    if (closeByMiddleWords(aw, bw)) return 'd';
  }
  if (la.length >= 6 && lb.length >= 6 && editDistance(la, lb) <= 2) return 'c';
  return '';
}

// Close, by Decision 4 as #12360 rules it. A shared first name alone is not
// a match ("Mara Rossi" / "Mara Esempio").
export function namesAreClose(a, b) {
  return closeCase(a, b) !== '';
}

// Closest first (§3.142 Decision 3, #12360 ruling 3): (e), then (a), (b) and
// (d), then (c); within one, fewer edits between the letters forms first;
// then the book's order.
function closenessRank(typed, name) {
  const c = closeCase(typed, name);
  const tier = c === 'e' ? 0 : c === 'c' ? 2 : 1;
  return [tier, editDistance(lettersForm(typed), lettersForm(name))];
}

// A name as it is spelled, for "letter for letter" (#12360 ruling 5, step
// 1): NFC, the ends trimmed, runs of white space as one space. Capitals count.
export function spelledName(name) {
  return (name || '').normalize('NFC').trim().replace(/\s+/g, ' ');
}

// What Save will do with a typed payer name, against the client book
// (§3.142 Decision 3): empty, the same as a client (nothing to ask), the
// same as clients spelled in more than one way (asked which), close to one
// or more (at most 3, closest first), or new. `clients` is the book as
// loaded ([{ id, name }, ...]).
// The server's limit on a payer's or a new client's name (aspirant-server
// maxManualSenderRunes). The fields no longer cut a paste at it (system_3
// #12304 ruling 2), so the matcher keeps the bound the cut used to give
// (security review on #10549, c65494): a name past it is new to every client
// and is never compared, so a pasted multi-kilobyte string runs no edit
// distance against the book on each keystroke. Save's refusal says why.
export const PAYER_NAME_MAX = 200;

// The question shows at most this many "Use …" buttons (#12360 ruling 5): a
// fourth client is picked from the list, where every client has its entry.
export const QUESTION_BUTTONS = 3;

// Step 1 (#12393 ruling 4, amending #12360 ruling 5): the clients whose names
// read like the text (clientLabels.js "read alike"). A name made only of
// marks, such as "...", is taken here and by no other step (M3).
function stepOne(name, clients) {
  return clients.filter((c) => readAlike(c.name, name));
}

// Step 2: the clients that are the same as the text, and with each of them
// its namesakes, in the book's order.
function stepTwo(name, clients) {
  const same = clients.filter((c) => namesAreSame(c.name, name));
  if (!same.length) return [];
  return clients.filter((c) => same.includes(c) || same.some((s) => readAlike(s.name, c.name)));
}

// Steps 1 and 2 for `name`, or null when neither takes a client. One client
// is the match. Two or more are asked about: state 'several', every one of
// them in the book's order (the question draws the first three). A
// difference ze cannot see never chooses a client, so step 3 ("the first in
// the book's order") is gone.
function sameClients(name, clients) {
  let hits = stepOne(name, clients);
  if (!hits.length) hits = stepTwo(name, clients);
  if (!hits.length) return null;
  if (hits.length === 1) return { state: 'same', client: hits[0] };
  return { state: 'several', candidates: hits };
}

// The texts a name is matched as: the typed text, then the text Save would
// send for a new client, the tidied name (#12360 ruling 5).
function matchedTexts(typed) {
  const name = spelledName(typed);
  const tidied = spelledName(tidyName(name));
  return tidied === name ? [name] : [name, tidied];
}

// Whether the field's text fits a client: step 1 or step 2 would take that
// client, each step asked on its own (#12393, N16, T1). So with "Anna Lena
// Schmidt" in the field, "Anna-Lena Schmidt" fits though step 1 takes "Anna
// Lena Schmidt".
export function fitsClient(typed, client, clients) {
  if (!client) return false;
  const name = spelledName(typed);
  if (!name || [...name].length > PAYER_NAME_MAX) return false;
  return matchedTexts(name).some((t) => readAlike(client.name, t) || stepTwo(t, clients).some((c) => c.id === client.id));
}

// What Save will do with the text in "Paid by" or a row of "Add payers".
// `held` is the client the dialog holds (#12393 ruling 5), or null.
//   Step 0: a held client is the match while the text fits it. The match then
//   carries `held` and, in `fitsSeveral`, whether the text fits more clients
//   than it, so the line can name the one held (M8, N16).
//   Steps 1 and 2: sameClients, on the typed text and then the tidied one.
//   Then "close", then new.
export function matchPayer(typed, clients, held = null) {
  const name = spelledName(typed);
  if (!name) return { state: 'empty' };
  if ([...name].length > PAYER_NAME_MAX) return { state: 'new' };
  if (held && fitsClient(name, held, clients)) {
    const fitsSeveral = clients.some((c) => c.id !== held.id && fitsClient(name, c, clients));
    return { state: 'same', client: held, held: true, fitsSeveral };
  }
  let hit = null;
  for (const t of matchedTexts(name)) {
    hit = sameClients(t, clients);
    if (hit) break;
  }
  if (hit) return hit;
  const close = clients
    .filter((c) => namesAreClose(c.name, name))
    .map((c, i) => [c, closenessRank(name, c.name), i])
    .sort((x, y) => x[1][0] - y[1][0] || x[1][1] - y[1][1] || x[2] - y[2])
    .map((x) => x[0])
    .slice(0, 3);
  if (close.length) return { state: 'close', candidates: close };
  return { state: 'new' };
}

// §3.142 Decision 6: tidying a payer's name stops at what is certain, for
// turning typed free text into a new client-book record. Trim and collapse
// spaces. A name written all in capitals or all in lower case is capitalised
// word by word ("MARA ESEMPIO" becomes "Mara Esempio"). A name in mixed case
// is kept as written, because someone wrote it that way.
//
// Where a word starts (system_3 #12314, design c83830, amending Decision 6):
// after a space and after a hyphen ("Anna-Lena"). After an apostrophe only
// when it is the one apostrophe in its word and more than one letter follows
// it before the word ends ("O'Brien", "D'Angelo"; not "Max's", not
// "Rock'n'roll": a word with two is a contraction, not a name prefix).
//
// aspirant-server's tidyPayerName is the same rule, for "Add payers". Both
// are run against one table of cases, tests/e2e/fixtures/payer_tidy_cases.json
// here and a copy beside the server's test. So each character is cased on its
// own, as Go does: a letter whose upper case is two letters ("ß", "SS") keeps
// its own, and "STRAßE GMBH" counts as written in capitals.
const APOSTROPHES = new Set(["'", '’']);
const isLetter = (ch) => /\p{L}/u.test(ch);
const isWordEnd = (ch) => ch === ' ' || ch === '-';

function upperOne(ch) {
  const up = ch.toUpperCase();
  return [...up].length === 1 ? up : ch;
}

function lowerOne(ch) {
  return [...ch.toLowerCase()][0] ?? ch;
}

// Whether the apostrophe at `chars[at]` starts a new word.
function apostropheStartsWord(chars, at) {
  let from = at;
  while (from > 0 && !isWordEnd(chars[from - 1])) from -= 1;
  let to = at + 1;
  while (to < chars.length && !isWordEnd(chars[to])) to += 1;
  const word = chars.slice(from, to);
  if (word.filter((ch) => APOSTROPHES.has(ch)).length !== 1) return false;
  return chars.slice(at + 1, to).filter(isLetter).length > 1;
}

export function tidyName(raw) {
  const trimmed = (raw || '').trim().replace(/\s+/g, ' ');
  const chars = [...trimmed];
  const allUpper = chars.every((ch) => upperOne(ch) === ch);
  const allLower = chars.every((ch) => lowerOne(ch) === ch);
  if (!trimmed || (!allUpper && !allLower)) return trimmed;
  const lower = chars.map(lowerOne);
  let out = '';
  let start = true;
  lower.forEach((ch, i) => {
    if (start && isLetter(ch)) {
      out += upperOne(ch);
      start = false;
      return;
    }
    out += ch;
    if (isWordEnd(ch)) start = true;
    else if (APOSTROPHES.has(ch)) start = apostropheStartsWord(lower, i);
    else start = false;
  });
  return out;
}

// The endings a web domain in a payer's name carries. A fixed list, not "any
// dot followed by letters": "Dr.Beispiel" and "St.Gallen" are names.
const DOMAIN_ENDINGS = ['com', 'io', 'de', 'net', 'org', 'eu', 'co', 'app', 'shop', 'store', 'online', 'me', 'ai', 'tv', 'it', 'fr', 'es', 'nl', 'at', 'ch', 'uk'];
const DOMAIN_IN_NAME = new RegExp(`(^|[\\s(*])[a-z0-9-]{2,}\\.(${DOMAIN_ENDINGS.join('|')})(?=$|[\\s/),])`, 'i');

// A code of letters and digits, as a card payment's reference has it
// ("7c4e1a9b"): one word of six or more characters that switches between
// letters and digits at least twice. "Studio54" switches once and is a name.
function hasMixedCode(name) {
  for (const word of name.split(/\s+/)) {
    if (word.length < 6 || !/^[a-z0-9]+$/i.test(word)) continue;
    let switches = 0;
    for (let i = 1; i < word.length; i += 1) {
      if (/[0-9]/.test(word[i]) !== /[0-9]/.test(word[i - 1])) switches += 1;
    }
    if (switches >= 2) return true;
  }
  return false;
}

// True when a payer's or a client's name looks like a card payment or an
// online service, not a client (system_3 #11507, Design ack c71154): it holds
// a web domain ("Musterplatz.io") or a code of letters and digits ("7c4e1a9b").
// A plain company name is never flagged: "Galerie Nord" is a client. It is a
// hint for the owner to act on; nothing is decided by it.
export function looksLikeCardPaymentOrService(name) {
  const raw = (name || '').trim();
  if (!raw) return false;
  return DOMAIN_IN_NAME.test(raw) || hasMixedCode(raw);
}

// The pairs of clients that look like the same person: "the same" or "close"
// by Decision 4. `clients` is the book ([{ id, name }, ...]); each pair comes
// back once, as [a, b] in the book's order.
export function lookAlikePairs(clients) {
  const pairs = [];
  for (let i = 0; i < clients.length; i += 1) {
    for (let j = i + 1; j < clients.length; j += 1) {
      const a = clients[i];
      const b = clients[j];
      if (namesAreSame(a.name, b.name) || namesAreClose(a.name, b.name)) pairs.push([a, b]);
    }
  }
  return pairs;
}
