// The line an act leaves where its row stood (system_3 #12301): a removed
// transaction, a restored or deleted row in the removed view, a deleted
// draft, a saved row that moved. A line is status, never an error: muted,
// `role="status"`, and it takes focus itself (review point 1), so a second
// Enter on the button that confirmed the act does nothing.
//
// A line is drawn as a pseudo-row: the row it stands for, as it was, with
// `line` set. It sorts, groups and filters as that row would (review
// point 3), and it is never counted or selected as a row (review point 2).

import { formatMoney } from './api.js';
import { invoiceState, newestFirst } from './ledgerRows.js';
import { monthKey, monthLabel } from './listGroups.js';

// The removed view's own words for a delete (review point 5, security
// c66065: the copy never promises erasure).
export const DELETED_FOR_GOOD = 'Deleted from your book; the change is kept in its history.';
export const ALREADY_RESTORED = 'Already restored.';

// The amount with its sign, as the line prints it. RowLine keeps it one
// unbreakable piece, so "-" never ends a line with "€45.99" starting the
// next one (design c83261 on #12301).
export function signedAmount(row) {
  const amount = formatMoney(row.amount_cents, row.currency);
  return row.direction === 'out' ? `-${amount}` : amount;
}

// "Removed: Sören Strauß, €85.00"; an expense "Removed: Farbenhaus,
// -€45.99"; a payment that was on a draft adds "Taken off its draft."
// (ruling 1).
export function removedText(row) {
  const who = row.who || row.what || '—';
  const head = `Removed: ${who}, ${signedAmount(row)}`;
  return row.payment && invoiceState(row.payment) === 'draft' ? `${head}. Taken off its draft.` : head;
}

// Ruling 3: "Restored to November 2026."
export function restoredText(row) {
  const key = monthKey(row.paid_on);
  return key ? `Restored to ${monthLabel(key)}.` : 'Restored.';
}

// Ruling 4 with review point 6.
export function draftDeletedText(paymentCount) {
  return paymentCount > 0 ? 'Draft deleted. Its payments can be invoiced again.' : 'Draft deleted.';
}

// Ruling 5: where a saved row went, said in its old place.
export function savedMovedText(paidOn) {
  const key = monthKey(paidOn);
  return key ? `Saved. Now under ${monthLabel(key)}.` : 'Saved.';
}
export const SAVED_HIDDEN = 'Saved. Hidden by the filters above.';

// A pseudo-row for a line: the row as it was, under the line's own key, so a
// row and the line for its old place can both be drawn.
export function lineRow(row, line) {
  return { ...row, key: `line:${line.kind}:${row.key}`, rowKey: row.key, line };
}

// The kinds of line that stand for a row that has left its list. While the
// list still holds the row (the refetch after the act has not landed), the
// line is drawn in its place and the row is not. A "saved" line marks a row's
// old place and a "note" one a row that is back, so both rows stay.
const REPLACES_ROW = new Set(['removed', 'restored', 'deleted']);

// The transaction rows with the lines merged in, in the list's own order.
export function withLines(rows, lines) {
  if (!lines.length) return rows;
  const replaced = new Set(lines.filter((l) => REPLACES_ROW.has(l.line.kind)).map((l) => l.rowKey));
  return [...rows.filter((r) => !replaced.has(r.key)), ...lines].sort(newestFirst);
}

export const isLine = (row) => !!(row && row.line);
