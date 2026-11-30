// How the Invoices app folds its long lists (design_conventions §3.145,
// system_3 #10622): Clients by first letter, Invoices by month. One module, so
// every list groups and orders the same way.

// German order, case- and accent-insensitive: "Ärztin" sorts with A, and
// "bauer" with "Bach". The server's `name asc` is byte order, which puts Ä
// after Z and lowercase after capitals, so the client sorts for itself.
export const collator = new Intl.Collator('de', { sensitivity: 'base' });

export const OTHER_LETTER = '#';

// The letter a name files under: its first letter folded to its base, A-Z
// (Ä→A, Ö→O, Ü→U, ß→S). A name that starts with a digit or a symbol files
// under "#".
export function letterKey(name) {
  const first = String(name || '').trim().charAt(0);
  if (!first) return OTHER_LETTER;
  // Before uppercasing: 'ß'.toUpperCase() is "SS", two letters.
  if (first === 'ß' || first === 'ẞ') return 'S';
  const base = first.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  return /^[A-Z]$/.test(base) ? base : OTHER_LETTER;
}

// Rows grouped by the letter of `nameOf(row)`: `[{ key, rows }]`, letters A-Z
// and "#" last, rows ordered by the same collator within each letter.
export function groupByLetter(rows, nameOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = letterKey(nameOf(row));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    if (a === OTHER_LETTER) return b === OTHER_LETTER ? 0 : 1;
    if (b === OTHER_LETTER) return -1;
    return a.localeCompare(b);
  });
  return keys.map((key) => ({
    key,
    rows: groups.get(key).sort((a, b) => collator.compare(nameOf(a), nameOf(b))),
  }));
}

// "2026-11-13T00:00:00Z" or "2026-11-13" -> "2026-11"; '' for no date.
export function monthKey(date) {
  const s = String(date || '');
  return /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : '';
}

// "2026-11" -> "November 2026", in the browser's month names like every other
// date on the page.
export function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}

// A payment the server will never invoice: an N26 row whose payer is PayPal is
// the transfer of PayPal money already listed payment by payment
// (aspirant-server isPayPalTransferIntoN26, system_3 #9881).
const isPayPalTransferIntoN26 = (p) => p.source === 'n26' && String(p.sender_name || '').toLowerCase().includes('paypal');

// The payments "Generate invoices" looks at for a month ("YYYY-MM"): money in,
// marked Paid work, paid in that month (system_3 #11505). Mirrors
// aspirant-server's monthCandidateIDs, which stays the authority; this only
// lets the page say how many there are before the press. The listed payments
// already leave out removed ones.
export function invoiceCandidates(payments, month) {
  return (payments || []).filter(
    (p) => p.kind === 'incoming' && p.category === 'paid_work' && monthKey(p.paid_on) === month && !isPayPalTransferIntoN26(p),
  );
}

// Of those, the ones no invoice covers yet. `payment.invoice` is the invoice a
// payment is on now, a draft or an issued one (never a cancelled one).
export const uninvoicedCandidates = (payments, month) => invoiceCandidates(payments, month).filter((p) => !p.invoice);

// Every month ("YYYY-MM") that has a candidate payment, newest first.
export function candidateMonths(payments) {
  const months = new Set();
  for (const p of payments || []) {
    const key = monthKey(p.paid_on);
    if (key && invoiceCandidates([p], key).length) months.add(key);
  }
  return [...months].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

// The month an invoice belongs to in the month view: the month its work was
// done (design ack c70970 on system_3 #11505). One with no work date falls
// back to its issue date; one with neither has no month and shows only under
// "All months".
export const workMonth = (row) => monthKey(row.service_date_from) || monthKey(row.issue_date);

export const DRAFTS_GROUP = 'drafts';

// Invoices grouped for the list (§3.145 Decision 1): a "Drafts" group first,
// for rows with no issue date, then one group per month of the issue date,
// newest month first, and newest first within a month. A cancelled invoice
// keeps its issue date, so it stays in its month. Drafts run newest work
// first (§3.173 Decision 33, system_3 #12280): by the work's first day, the
// day that files it under its month (workMonth) and that "Work done" prints
// first, then newest made first, and a draft with no work date last. Returns
// `[{ key, label, rows }]`; `key` is "drafts" or "YYYY-MM".
export function groupInvoicesByMonth(rows) {
  const drafts = [];
  const months = new Map();
  for (const row of rows) {
    const key = monthKey(row.issue_date);
    if (!key) {
      drafts.push(row);
      continue;
    }
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(row);
  }
  const newestFirst = (a, b) => {
    const da = String(a.issue_date);
    const db = String(b.issue_date);
    if (da !== db) return da < db ? 1 : -1;
    return (b.id || 0) - (a.id || 0);
  };
  const groups = [...months.keys()]
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .map((key) => ({ key, label: monthLabel(key), rows: months.get(key).sort(newestFirst) }));
  if (drafts.length) groups.unshift({ key: DRAFTS_GROUP, label: 'Drafts', rows: drafts.sort(newestWorkFirst) });
  return groups;
}

// A draft's first day of work, as workMonth reads it. '' when it has none,
// which sorts it last.
function firstWorkDay(row) {
  return String(row.service_date_from || '').slice(0, 10);
}

function newestWorkFirst(a, b) {
  const da = firstWorkDay(a);
  const db = firstWorkDay(b);
  if (da !== db) return da < db ? 1 : -1;
  return (b.id || 0) - (a.id || 0);
}

// Rows grouped by the month of `dateOf(row)` (§3.145 Decision 1): newest month
// first, `[{ key, label, rows }]` with `key` "YYYY-MM". Rows keep the order
// they came in, so the caller sorts them (newest day first) before grouping.
export function groupByMonth(rows, dateOf) {
  const months = new Map();
  for (const row of rows) {
    const key = monthKey(dateOf(row));
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(row);
  }
  return [...months.keys()]
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .map((key) => ({ key, label: key ? monthLabel(key) : 'No date', rows: months.get(key) }));
}

// The month groups from `groupByMonth` (newest first), with every month
// between the oldest one and `throughKey` ("YYYY-MM", normally this month)
// that has no rows added as `{ key, label, rows: [], empty: true }`. A month
// with no entries is a real zero, and a missing one reads as no data at all
// (D2; UX walk AM6, system_3 #11023). Nothing is added before the oldest
// month with rows, and the undated group ('' key) stays last.
export function fillEmptyMonths(groups, throughKey) {
  const dated = groups.filter((g) => g.key);
  if (!dated.length) return groups;
  const have = new Map(dated.map((g) => [g.key, g]));
  const oldest = dated[dated.length - 1].key;
  const newest = throughKey && throughKey > dated[0].key ? throughKey : dated[0].key;
  const out = [];
  let [y, m] = newest.split('-').map(Number);
  for (let guard = 0; guard < 1200; guard++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(have.get(key) || { key, label: monthLabel(key), rows: [], empty: true });
    if (key <= oldest) break;
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
  }
  return [...out, ...groups.filter((g) => !g.key)];
}

// Which groups are open now, as a Set of keys (§3.145 Decision 3, §3.17):
// - while a filter is active, every group, unless ze closed one (R2);
// - otherwise zir own choice this visit (`chosen`, key -> open);
// - otherwise the default: a lone group (R3), and whatever `defaultOpen` says.
// `chosenWhileFiltered` is kept apart and dropped by the caller when the
// filter changes, so clearing a filter brings back the folds from before.
export function openGroupKeys(groups, { filtered = false, chosen = {}, chosenWhileFiltered = {}, defaultOpen }) {
  const open = new Set();
  for (const g of groups) {
    let on;
    if (filtered) on = g.key in chosenWhileFiltered ? chosenWhileFiltered[g.key] : true;
    else if (g.key in chosen) on = chosen[g.key];
    else on = groups.length === 1 || defaultOpen(g);
    if (on) open.add(g.key);
  }
  return open;
}

// `Map(rowKey -> groupKey)` for a list of groups: a snapshot to compare
// against after a reload.
export function groupOfRows(groups, keyOf) {
  const map = new Map();
  for (const g of groups) for (const row of g.rows) map.set(keyOf(row), g.key);
  return map;
}

// The rows that are new, or now in another group, since `before` (a
// `groupOfRows` snapshot): `[{ key, group }]` in list order, so the first is
// the newest. After a save or an import these are the groups to open and the
// row to bring into view (§3.145 Decision 2).
export function landedRows(before, groups, keyOf) {
  const landed = [];
  for (const g of groups) {
    for (const row of g.rows) {
      const key = keyOf(row);
      if (before.get(key) !== g.key) landed.push({ key, group: g.key });
    }
  }
  return landed;
}

// "September 2026", "September–November 2026" or "November 2026–January
// 2027": where a batch of rows went, for the import line (§3.145 Decision 2).
export function monthSpanLabel(keys) {
  const sorted = [...new Set(keys)].filter(Boolean).sort();
  if (!sorted.length) return '';
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first === last) return monthLabel(first);
  if (first.slice(0, 4) === last.slice(0, 4)) {
    const [y, m] = first.split('-').map(Number);
    const firstName = new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'long' });
    return `${firstName}–${monthLabel(last)}`;
  }
  return `${monthLabel(first)}–${monthLabel(last)}`;
}

// "YYYY-MM" of a Date, in the browser's own calendar like the rest of the page.
export const monthOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

// The month the Invoices tab opens on (system_3 #11505, #12278 ruling 7): the
// newest month, never after `current`, with something waiting. A payment still
// to invoice waits in the month it was paid, where Generate drafts it. A draft
// waits in its work month, where the month view files it. With `invoices` null
// (the list could not be read) a draft is read off its payments instead, as
// before #12278. '' when nothing waits, which is every month.
export function openingMonth(payments, invoices, current) {
  const months = new Set();
  for (const m of candidateMonths(payments)) {
    const own = invoiceCandidates(payments, m);
    if (own.some((p) => !p.invoice)) months.add(m);
    else if (!invoices && own.some((p) => p.invoice.status === 'draft')) months.add(m);
  }
  for (const r of invoices || []) {
    const key = r.status === 'draft' ? workMonth(r) : '';
    if (key) months.add(key);
  }
  return [...months].filter((m) => !current || m <= current).sort().pop() || '';
}
