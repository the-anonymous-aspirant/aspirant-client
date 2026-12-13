// A namesake's label (system_3 #12393, rulings 1 and 2). Two clients of one
// book whose names read alike are namesakes. Wherever the app offers or
// shows such a client it writes the name as stored and a second fact in
// round brackets: "Mara Esempio (Hauptstraße 5)". A client with no namesake
// is written by its name, as before.
//
// The fact is only ever shown. It is never stored, never sent to the server,
// never printed on an invoice and never written to an export. The labels are
// worked out from the book the page holds, each time it is drawn.
import { formatBerlinDay } from './days.js';

// "Read alike" (#12393, M11, N8, N19, T2), in this order:
//   - each hidden character (Unicode categories Cc and Cf) is taken out,
//     except that a tab, a line feed, a vertical tab, a form feed and a
//     carriage return count as a space. U+0085 (Cc) and U+FEFF (Cf) are taken
//     out with the rest: JavaScript's \s holds the second and Go's white space
//     the first, so both sides drop both;
//   - NFC, the ends trimmed, and runs of white space as one space;
//   - each of #12360's seven apostrophes reads as ', and each of its five
//     hyphens as -.
// Capitals count. aspirant-server's readAlikeForm is the same list, and both
// sides run one table of pairs: tests/e2e/fixtures/name_read_alike_pairs.json
// here and server/handlers/testdata/name_read_alike_pairs.json there. Change
// both together.
const SPACE_CONTROLS = new Set([0x09, 0x0a, 0x0b, 0x0c, 0x0d]);
const HIDDEN = /[\p{Cc}\p{Cf}]/u;
// ' ’ ‘ ´ ` ʼ ′ (U+0027, U+2019, U+2018, U+00B4, U+0060, U+02BC, U+2032).
const APOSTROPHES = new Set([0x27, 0x2019, 0x2018, 0xb4, 0x60, 0x2bc, 0x2032]);
// - ‐ ‑ – — (U+002D, U+2010, U+2011, U+2013, U+2014).
const HYPHENS = new Set([0x2d, 0x2010, 0x2011, 0x2013, 0x2014]);

export function readAlikeForm(name) {
  let shown = '';
  for (const ch of String(name || '')) {
    const cp = ch.codePointAt(0);
    if (SPACE_CONTROLS.has(cp)) shown += ' ';
    else if (!HIDDEN.test(ch)) shown += ch;
  }
  let out = '';
  for (const ch of shown.normalize('NFC').replace(/\s+/g, ' ').trim()) {
    const cp = ch.codePointAt(0);
    out += APOSTROPHES.has(cp) ? "'" : HYPHENS.has(cp) ? '-' : ch;
  }
  return out;
}

// Whether two names read alike: equal by the list above, and not empty.
export function readAlike(a, b) {
  const ra = readAlikeForm(a);
  return ra !== '' && ra === readAlikeForm(b);
}

// The groups of namesakes, two or more clients each, in the book's order
// (by each group's first client).
export function namesakeGroups(clients) {
  const byForm = new Map();
  for (const c of clients || []) {
    const form = readAlikeForm(c.name);
    if (!form) continue;
    if (!byForm.has(form)) byForm.set(form, []);
    byForm.get(form).push(c);
  }
  return [...byForm.values()].filter((group) => group.length > 1);
}

function addressLines(c) {
  return String(c.address || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

const trimmed = (v) => String(v || '').trim();

// Ruling 2's rows a to f, each a fact as shown, with the words for a client
// that has none. Row g, the order they were added in, is the last and is
// given whatever the book holds. Never used: the IBAN, the notes and the
// profile links.
const ROWS = [
  (c) => addressLines(c)[0] || 'no postal address',
  (c) => addressLines(c).join(', ') || 'no postal address',
  (c) => trimmed(c.email) || 'no email',
  (c) => trimmed(c.paypal_email) || 'no PayPal email',
  (c) => trimmed(c.phone) || 'no phone',
  (c) => (formatBerlinDay(c.created_at) ? `added ${formatBerlinDay(c.created_at)}` : ''),
];

const ORDINAL_WORDS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];

// "first" to "ninth", then the number with its usual ending: 10th, 21st,
// 22nd, 23rd, 111th.
export function addedOrdinal(n) {
  if (n >= 1 && n <= ORDINAL_WORDS.length) return ORDINAL_WORDS[n - 1];
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
}

// Two facts, or a label and a name, differ when they do not read alike,
// without regard to capitals (N1, N8).
const looseForm = (s) => readAlikeForm(s).toLowerCase();

// A namesake's label is its name, then a fact in round brackets.
//
// For each group, in the book's order, the first row that serves gives every
// client of the group its fact, so ze compares like with like. A row serves
// when (M1, M2, N8):
//   - every two of the group differ in it, with the words for an empty one
//     put in;
//   - no label it would give reads like the name of any client in the book,
//     or like a label already given to a client of an earlier group.
// Row g is by id, lowest first, which is the order they were added in, not
// the book's order (M10).
//
// The facts of a book: a Map from a namesake's id to its label's fact, the
// part in round brackets, without them. A place that shows the name and the
// fact apart (the Invoices list, system_3 #13001 ruling 2) takes them from
// here, never by splitting a label at "(": a name can hold brackets.
export function clientFacts(clients) {
  const facts = new Map();
  const names = new Set((clients || []).map((c) => looseForm(c.name)));
  const given = new Set();
  for (const group of namesakeGroups(clients)) {
    let chosen = null;
    for (const row of ROWS) {
      const tried = group.map(row);
      if (tried.some((f) => !f)) continue;
      const forms = tried.map(looseForm);
      if (new Set(forms).size !== forms.length) continue;
      const texts = group.map((c, i) => `${c.name} (${tried[i]})`);
      if (texts.some((t) => names.has(looseForm(t)) || given.has(looseForm(t)))) continue;
      chosen = tried;
      break;
    }
    if (!chosen) {
      const rank = new Map([...group].sort((a, b) => a.id - b.id).map((c, i) => [c.id, i + 1]));
      chosen = group.map((c) => `added ${addedOrdinal(rank.get(c.id))}`);
    }
    group.forEach((c, i) => {
      facts.set(c.id, chosen[i]);
      given.add(looseForm(`${c.name} (${chosen[i]})`));
    });
  }
  return facts;
}

// The labels of a book: a Map from a namesake's id to its label, its name
// and its fact. A client with no namesake has no entry; labelOf writes it by
// its name.
export function clientLabels(clients) {
  const byId = new Map((clients || []).map((c) => [c.id, c]));
  const labels = new Map();
  for (const [id, fact] of clientFacts(clients)) labels.set(id, `${byId.get(id).name} (${fact})`);
  return labels;
}

// How the app writes a client: its label when it has a namesake, else its
// name as stored.
export function labelOf(client, labels) {
  if (!client) return '';
  return (labels && labels.get(client.id)) || client.name;
}
