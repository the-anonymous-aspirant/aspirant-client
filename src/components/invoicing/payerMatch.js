// "The same" and "close" (design_agent c65348 on #10539, §3.142 Decision 4):
// defined once, for both surfaces (hand entry here, and the payers dialog of
// #10536/#10550). Normalise both names: fold case, strip accents, drop `.`,
// `,`, `-` and `'`, and collapse spaces.
// Combining diacritical marks (U+0300-U+036F), the range NFD splits an
// accented letter into: the base letter plus one of these. Built from code
// points, not a literal escape in source, so the range is unambiguous
// however this file is viewed or re-saved.
const COMBINING_MARKS = new RegExp(`[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`, 'g');

export function normalizeName(name) {
  return (name || '')
    .normalize('NFD')
    .replace(COMBINING_MARKS, '') // strip accent marks left by NFD
    .toLowerCase()
    .replace(/[.,'’‘-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Decision 4's normalised "contains" (§3.142 Decision 2): `name` holds what
// ze typed, once both are normalised, so accents, case and the dropped marks
// never keep a real match out. Empty typing matches every name. One
// definition for every list that narrows by a name as ze types: "Paid by",
// the payers dialog and the Clients search (system_3 #12285).
export function nameContains(name, typed) {
  const q = normalizeName(typed);
  return !q || normalizeName(name).includes(q);
}

function wordsOf(normalized) {
  return normalized.split(' ').filter(Boolean);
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
// Esempio"). "Shorter" is by normalised length, as the examples are.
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

// The same: the normalised names are equal. Nothing is asked.
export function namesAreSame(a, b) {
  const na = normalizeName(a);
  return !!na && na === normalizeName(b);
}

// Close, by Decision 4 (a)-(d). Never true when the names are the same
// (namesAreSame is the caller's first check) or either is empty. A shared
// first name alone is not a match ("Mara Rossi" / "Mara Esempio"): rule (b)
// needs every word to align, not just one.
export function namesAreClose(a, b) {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb || na === nb) return false;
  const aw = wordsOf(na);
  const bw = wordsOf(nb);
  if (sameWordsAnyOrder(aw, bw)) return true;
  if (closeByPrefix(aw, bw, na.length, nb.length)) return true;
  if (closeByMiddleWords(aw, bw)) return true;
  const letters = (s) => s.replace(/ /g, '').length;
  return letters(na) >= 6 && letters(nb) >= 6 && editDistance(na, nb) <= 2;
}

// Ranks a close match "closest first": a word-order or prefix match (a/b)
// outranks an edit-distance-only match (c), and within either tier the
// smaller edit distance sorts first.
function closenessRank(typed, name) {
  const na = normalizeName(typed);
  const nb = normalizeName(name);
  const aw = wordsOf(na);
  const bw = wordsOf(nb);
  const tier = sameWordsAnyOrder(aw, bw) || closeByPrefix(aw, bw, na.length, nb.length) || closeByMiddleWords(aw, bw) ? 0 : 1;
  return [tier, editDistance(na, nb)];
}

// What Save will do with a typed payer name, against the client book
// (§3.142 Decision 3): empty, the same as a client (nothing to ask), close to
// one or more (at most 3, closest first), or new. `clients` is the book as
// loaded ([{ id, name }, ...]).
// The server's limit on a payer's or a new client's name (aspirant-server
// maxManualSenderRunes). The fields no longer cut a paste at it (system_3
// #12304 ruling 2), so the matcher keeps the bound the cut used to give
// (security review on #10549, c65494): a name past it is new to every client
// and is never compared, so a pasted multi-kilobyte string runs no edit
// distance against the book on each keystroke. Save's refusal says why.
export const PAYER_NAME_MAX = 200;

export function matchPayer(typed, clients) {
  const name = (typed || '').trim();
  if (!name) return { state: 'empty' };
  if ([...name].length > PAYER_NAME_MAX) return { state: 'new' };
  const same = clients.find((c) => namesAreSame(c.name, name));
  if (same) return { state: 'same', client: same };
  const close = clients
    .filter((c) => namesAreClose(c.name, name))
    .sort((a, b) => {
      const [ta, da] = closenessRank(name, a.name);
      const [tb, db] = closenessRank(name, b.name);
      return ta - tb || da - db;
    })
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
