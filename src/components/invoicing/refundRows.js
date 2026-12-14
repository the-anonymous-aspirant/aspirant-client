// The counting rule for PayPal refund and reversal rows (system_3 #12350,
// ruling 3). It mirrors aspirant-server's countPayPalRows
// (handlers/invoicing_paypal_rows_count.go), and both run the spec's case
// table (tests/e2e/fixtures/paypal_rows_cases.json, a copy of the server's).
//
//   - A row counts only while its payment counts. That is the caller's test:
//     this function says what each row counts for when it does.
//   - Rows are read in the order of their days. On one day: Reversals, then
//     Reversals returned, then Refunds paid, and within a kind PayPal's id,
//     ascending.
//   - Refunded so far adds each Refund paid. Reversed so far adds each
//     Reversal and subtracts each Reversal returned, and is set to 0 whenever
//     a return would take it below 0, at each row (case R).
//   - Taken back so far is the lower of refunded plus reversed, and the
//     payment's amount.
//   - Each row counts for the change it makes to taken back so far: a rise is
//     money out on the row's day, a fall money in.
//   - Kept is the payment's amount minus what is taken back now.

import { formatMoney } from './api.js';
import { writtenDay } from './days.js';

export const REFUND_PAID = 'refund_paid';
export const REVERSAL = 'reversal';
export const REVERSAL_RETURNED = 'reversal_returned';

const KIND_ORDER = { [REVERSAL]: 0, [REVERSAL_RETURNED]: 1, [REFUND_PAID]: 2 };

// A row's day as "yyyy-mm-dd", whether the server sent a day or a timestamp.
const dayOf = (row) => String(row.paid_on || '').slice(0, 10);

// The rows in the order of counting. A new array; the input is not changed.
export function sortRefundRows(rows) {
  return [...rows].sort((a, b) => {
    const da = dayOf(a);
    const db = dayOf(b);
    if (da !== db) return da < db ? -1 : 1;
    const ka = KIND_ORDER[a.kind] ?? 3;
    const kb = KIND_ORDER[b.kind] ?? 3;
    if (ka !== kb) return ka - kb;
    if (a.transaction_id === b.transaction_id) return 0;
    return a.transaction_id < b.transaction_id ? -1 : 1;
  });
}

// countRefundRows applies ruling 3 to one payment of amountCents and its rows
// ({ kind, transaction_id, paid_on, amount_cents }, amount positive).
// It returns:
//   rows: each row in the order of counting, as { row, changeCents,
//     overBefore }. changeCents > 0 is money out on the row's day, < 0 money
//     in, 0 counts for nothing. overBefore: refunded plus reversed was more
//     than the payment's amount before this row.
//   takenBackCents, keptCents: after the last row.
//   refundedPlusReversedCents: refunded plus reversed now, not held at the
//     payment's amount (ruling 7's second line shows while it is more).
export function countRefundRows(amountCents, rows) {
  let refunded = 0;
  let reversed = 0;
  let taken = 0;
  const out = [];
  for (const row of sortRefundRows(rows || [])) {
    const overBefore = refunded + reversed > amountCents;
    const amount = row.amount_cents || 0;
    if (row.kind === REFUND_PAID) refunded += amount;
    else if (row.kind === REVERSAL) reversed += amount;
    else if (row.kind === REVERSAL_RETURNED) reversed = Math.max(0, reversed - amount);
    const now = Math.min(refunded + reversed, amountCents);
    out.push({ row, changeCents: now - taken, overBefore });
    taken = now;
  }
  return {
    rows: out,
    takenBackCents: taken,
    keptCents: amountCents - taken,
    refundedPlusReversedCents: refunded + reversed,
  };
}

// What each kind is called on every surface (system_3 #12350, Words).
export const ROW_LABELS = {
  [REFUND_PAID]: 'Refund paid',
  [REVERSAL]: 'Reversal',
  [REVERSAL_RETURNED]: 'Reversal returned',
};

const takesMoneyBack = (row) => row.kind === REFUND_PAID || row.kind === REVERSAL;

// The stored rows by the id of the payment they follow. A row that follows
// no payment in the book (`payment_id` null) is in none.
export function rowsByPayment(rows) {
  const out = new Map();
  for (const r of rows || []) {
    if (r.payment_id == null) continue;
    if (!out.has(r.payment_id)) out.set(r.payment_id, []);
    out.get(r.payment_id).push(r);
  }
  return out;
}

// Ruling 7's line: what happened to the payment, or '' when no row takes
// money back (only a return, or none). The day is the last row's own day,
// in the order of counting. "Taken back" is ruling 3's figure now.
export function paymentLine(payment, rows) {
  if (!rows || !rows.some(takesMoneyBack)) return '';
  const money = (cents) => formatMoney(cents, payment.currency);
  const counted = countRefundRows(payment.gross_cents, rows);
  const day = writtenDay(dayOf(counted.rows[counted.rows.length - 1].row));
  if (rows.length === 1) {
    const row = rows[0];
    const verb = row.kind === REFUND_PAID ? 'refunded' : 'reversed';
    if (row.amount_cents < payment.gross_cents) return `${money(row.amount_cents)} ${verb} on ${day}`;
    return `${verb === 'refunded' ? 'Refunded' : 'Reversed'} in full on ${day}`;
  }
  if (counted.takenBackCents === 0) return `Reversed and returned, last change ${day}`;
  if (counted.keptCents === 0) return `Refunded or reversed in full, last change ${day}`;
  return `${money(counted.takenBackCents)} refunded or reversed, last change ${day}`;
}

// Ruling 7's second line, shown while refunded plus reversed is more than
// the payment now; '' otherwise. "The Book counts …" is left out while the
// payment does not count, and in the removed view (`counted` false).
export function overLine(payment, rows, counted) {
  const c = countRefundRows(payment.gross_cents, rows);
  if (c.refundedPlusReversedCents <= payment.gross_cents) return '';
  const money = (cents) => formatMoney(cents, payment.currency);
  return [
    `Its refunds and reversals come to ${money(c.refundedPlusReversedCents)} now, more than the payment of ${money(payment.gross_cents)}.`,
    counted ? `The Book counts ${money(c.takenBackCents)} of them.` : '',
    'Check it in PayPal.',
  ]
    .filter(Boolean)
    .join(' ');
}

// A row's "What" on Transactions (ruling 6): "Refund paid, payment of
// 3 Oct 2026". The day is the payment's.
export const rowWhat = (row, payment) => `${ROW_LABELS[row.kind] || row.kind}, payment of ${writtenDay(payment.paid_on)}`;

// A row as the dialog lists it (ruling 7): "-€30.00 on 12 Nov 2026 ·
// PayPal 4XY12345AB678901C"; a return is money in, with no sign.
export function dialogRowText(row, currency) {
  const amount = formatMoney(row.amount_cents, row.currency || currency);
  const sign = row.kind === REVERSAL_RETURNED ? '' : '-';
  return `${sign}${amount} on ${writtenDay(dayOf(row))} · PayPal ${row.transaction_id}`;
}

// "Kept": "€90.00 of €120.00".
export function keptText(payment, rows) {
  const c = countRefundRows(payment.gross_cents, rows);
  return `${formatMoney(c.keptCents, payment.currency)} of ${formatMoney(payment.gross_cents, payment.currency)}`;
}

// Ruling 3's Kept for a payment and its stored rows, in cents: the payment's
// amount less what is taken back now; its whole amount when no row follows it.
export function keptCents(payment, rows) {
  if (!rows || !rows.length) return payment.gross_cents || 0;
  return countRefundRows(payment.gross_cents || 0, rows).keptCents;
}

// Nothing is kept (system_3 #12350 ruling 10): with no live invoice the
// payment reads "No invoice needed", and the server refuses to invoice it
// (422 `payment_nothing_kept`). Mirrors aspirant-server's nothingKept
// (handlers/invoicing_kept.go), which tests Kept <= 0.
export function nothingKept(payment, rows) {
  return keptCents(payment, rows) <= 0;
}

// Why Create invoice and Generate invoices are held for g of the n ticked
// payments, refunded or reversed in full (ruling 10). One payment alone
// gets the server's own sentence, and the phone's bar the short form of the
// not-Paid-work caption (§3.173 Decision 50); asked of design in c91127.
export const NOTHING_KEPT_ONE = 'This payment was refunded or reversed in full, so there is nothing to invoice.';
export function nothingKeptCaption(g, n, narrow = false) {
  if (n === 1) return NOTHING_KEPT_ONE;
  const was = g === 1 ? 'was' : 'were';
  const it = g === 1 ? 'it' : 'them';
  if (narrow) return `${g} of the ${n} selected ${was} refunded or reversed in full. Deselect ${it} to invoice these.`;
  const forThem = g === 1 ? '' : ' for them';
  return `${g} of the ${n} selected ${was} refunded or reversed in full, so there is nothing to invoice${forThem}. Deselect ${it} to create or generate invoices.`;
}

// The month's line when its Generate has nothing to draft and leaves out
// `leftOut` of its paid-work payments, refunded or reversed in full (ruling
// 10); `invoiced` is how many of the rest already have an invoice. '' when
// none is left out, so the caller's own line stands.
export function monthLeftOutLine(monthName, leftOut, invoiced) {
  if (!leftOut) return '';
  if (invoiced) return `Every paid-work payment in ${monthName} has an invoice or was refunded or reversed in full.`;
  const was = leftOut === 1 ? 'payment was' : 'payments were';
  return `Nothing to invoice in ${monthName}: its ${leftOut} paid-work ${was} refunded or reversed in full.`;
}
