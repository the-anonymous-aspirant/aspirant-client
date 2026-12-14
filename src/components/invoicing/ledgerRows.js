// How a movement of money is named and ordered, in one place for the Book
// and Transactions (§3.140 Decision 3, §3.143 Decision 3, system_3 #10630).
// Payer- and bank-written text is only ever rendered as text interpolation.
import { CATEGORY_LABELS, SOURCE_LABELS, writtenDay } from './api.js';
import { categoryDisplay } from './expenseCategories.js';
import { REFUND_PAID, REVERSAL, REVERSAL_RETURNED, countRefundRows, rowWhat, rowsByPayment } from './refundRows.js';

// "What it was for" as two parts (design_agent's Design ack c64353 on
// system_3 #10459): `who`, the counterparty in body ink, then `what`, the
// note, muted only when it follows a counterparty. A part that already
// contains the other (trimmed, case-insensitive; a booking text often names
// the payee) is shown once, the longer one, in body ink.
export function describeRow(counterparty, note) {
  const who = String(counterparty || '').trim();
  const what = String(note || '').trim();
  if (who && what) {
    const w = who.toLowerCase();
    const n = what.toLowerCase();
    if (n.includes(w)) return { who: '', what };
    if (w.includes(n)) return { who, what: '' };
  }
  return { who, what };
}

// A payment's payer leads its row, whether imported or entered by hand.
export const paymentParts = (p) => describeRow(p.sender_name, p.note);

// An import stores an expense's payee in `reference` (aspirant-server
// invoicing_n26.go / invoicing_payments.go). A hand-entered expense keeps
// its payee in its own field, "Paid to" (§3.143 Decision 3, server
// #10555-A1); its `reference` is the dialog's free-text "Reference
// (optional)", which nothing says names a payee, so it stays the note's
// fallback and is never shown as a counterparty.
export const expenseParts = (e) =>
  e.entry === 'import' ? describeRow(e.reference, e.note) : describeRow(e.payee, e.note || e.reference);

// The reference a row may be named by (system_3 #12257): the server's
// `shown_reference`, the provider's own id, or empty when the server made the
// id up (an N26 statement or CSV row). A hand-entered row is never named by
// it (#11567). A server from before #12257 serves no `shown_reference`; its
// rows keep the transaction id they were named by then.
export function shownReference(record) {
  if (!record || record.entry === 'manual') return '';
  if (record.shown_reference === undefined) return record.transaction_id || '';
  return String(record.shown_reference || '').trim();
}

// How a control names a ledger row (#11567, #12257): its shown reference,
// or else its date and "who · what".
export function rowName(row) {
  const ref = shownReference(row.payment || row.expense);
  if (ref) return ref;
  return `${writtenDay(row.paid_on)} · ${[row.who, row.what].filter(Boolean).join(' · ') || '—'}`;
}

// The same for a payment record as an invoice serves it.
export function paymentName(p) {
  return rowName({ ...paymentParts(p), paid_on: p.paid_on, payment: p });
}

// A covered payment's line on an invoice: its date, payer and note, and its
// shown reference when it has one (#12257).
export function paymentSummary(p) {
  const { who, what } = paymentParts(p);
  return [writtenDay(p.paid_on), [who, what].filter(Boolean).join(' · ') || '—', shownReference(p)].filter(Boolean).join(' · ');
}

// "N26", "PayPal" or "By hand": a fact about the row, read on its muted date
// line (§3.143 Decision 3).
export function sourceLabel(row) {
  if (row.entry === 'manual') return 'By hand';
  return SOURCE_LABELS[row.source] || row.source || '';
}

// An expense's receipt button (system_3 #11791, design spec on #11630):
// "Add receipt" only when the list says none is attached; "Receipt" when one
// is, and when the list does not say (an older server), because an unknown is
// not shown as "none" (D2).
export function receiptButtonLabel(expense) {
  return expense && expense.has_receipt === false ? 'Add receipt' : 'Receipt';
}

// A payment's invoice as its row reads it: "Invoice 2026-014", "Draft", or
// nothing. The server names only the live invoice, never a cancelled one
// (aspirant-server `invoice`, system_3 #10666); a list without the field
// reads as no invoice.
// A payment's invoice state, for the Invoice filter and the row's state line
// (system_3 #11020, UX walk AM3): 'issued', 'draft' or 'none'. Every payment
// has one, so a row with no invoice says so instead of saying nothing (D2).
export function invoiceState(payment) {
  const inv = payment && payment.invoice;
  if (inv && inv.status === 'issued') return 'issued';
  if (inv && inv.status === 'draft') return 'draft';
  return 'none';
}

export function invoiceLabel(payment) {
  const inv = payment && payment.invoice;
  if (!inv) return '';
  if (inv.status === 'issued') return inv.invoice_number ? `Invoice ${inv.invoice_number}` : 'Invoice';
  if (inv.status === 'draft') return 'Draft';
  return '';
}

// A payment's issued invoice as the Book names it (system_3 #11509, design
// ack on that task; §3.143 Decision 7 as amended): `number` for the Invoice
// column, the number alone, and `line` where the column has no room,
// "Invoice 2026-014" as on Transactions. An issued invoice with no number
// reads "—" in the column. A draft has no number yet, and the server never
// names a cancelled invoice, so both, like no invoice, are two empty strings:
// the Book states no other invoice state.
export function bookInvoice(payment) {
  const inv = payment && payment.invoice;
  if (!inv || inv.status !== 'issued') return { number: '', line: '' };
  return { number: inv.invoice_number || '—', line: invoiceLabel(payment) };
}

// Newest first: the day the money moved, then the row entered last
// (§3.143 Decision 3, §3.145). A tie falls to the higher id, the later row
// of its table, then to money in before money out, so the order is the same
// on every load.
export function newestFirst(a, b) {
  if (a.paid_on !== b.paid_on) return a.paid_on < b.paid_on ? 1 : -1;
  const ac = a.created_at || '';
  const bc = b.created_at || '';
  if (ac !== bc) return ac < bc ? 1 : -1;
  if (a.id !== b.id) return b.id - a.id;
  return a.direction === b.direction ? 0 : a.direction === 'in' ? -1 : 1;
}

// Transactions' one list (§3.143 Decision 3): incoming payments and
// expenses in one row shape, newest first. `payment` / `expense` keep the
// source record for the controls only one direction has.
//
// A refund or reversal row stored from a PayPal file (system_3 #12350,
// ruling 6) is a row of its own, shown exactly while its payment is listed
// here. It is no payment and no expense (`payment` and `expense` are null,
// so nothing that means "this is a payment" counts it); `follows` is its
// payment, for the door, and `refund` the stored row. `changeCents` is what
// it counts for while its payment counts (ruling 3): > 0 money out, < 0
// money in, 0 nothing.
export function transactionRows(payments, expenses, categories = [], paypalRows = []) {
  const income = payments.map((p) => ({
    key: `p${p.id}`,
    id: p.id,
    direction: 'in',
    paid_on: p.paid_on,
    created_at: p.created_at,
    ...paymentParts(p),
    category: `in:${p.category}`,
    categoryLabel: CATEGORY_LABELS[p.category] || p.category,
    source: sourceLabel(p),
    invoice: invoiceLabel(p),
    amount_cents: p.gross_cents,
    currency: p.currency,
    transaction_id: p.transaction_id,
    payment: p,
    expense: null,
  }));
  const outgoing = expenses.map((e) => ({
    key: `e${e.id}`,
    id: e.id,
    direction: 'out',
    paid_on: e.paid_on,
    created_at: e.created_at,
    ...expenseParts(e),
    category: `out:${e.category}`,
    categoryLabel: categoryDisplay(e.category, categories),
    source: sourceLabel(e),
    invoice: '',
    amount_cents: e.amount_cents,
    currency: e.currency,
    transaction_id: e.transaction_id,
    payment: null,
    expense: e,
  }));
  return [...income, ...outgoing, ...followingRows(payments, paypalRows)].sort(newestFirst);
}

export const FOLLOWS_CATEGORY = 'follows';

// The rows that follow the given payments, in the Transactions row shape.
export function followingRows(payments, paypalRows) {
  const byPayment = rowsByPayment(paypalRows);
  const out = [];
  for (const p of payments) {
    const rows = byPayment.get(p.id);
    if (!rows) continue;
    const { who, what } = paymentParts(p);
    for (const { row, changeCents } of countRefundRows(p.gross_cents, rows).rows) {
      out.push({
        key: `r${row.transaction_id}`,
        id: row.id,
        direction: row.kind === REVERSAL_RETURNED ? 'in' : 'out',
        paid_on: row.paid_on,
        created_at: row.created_at,
        who: who || what,
        what: rowWhat(row, p),
        category: FOLLOWS_CATEGORY,
        categoryLabel: 'Follows its payment',
        source: 'PayPal',
        invoice: '',
        amount_cents: row.amount_cents,
        currency: row.currency || p.currency,
        transaction_id: row.transaction_id,
        payment: null,
        expense: null,
        follows: p,
        refund: row,
        changeCents,
      });
    }
  }
  return out;
}

// A row's door says what it does (D2, system_3 #12308 row 3; §3.173 Decision
// 51): "Open" for a payment on an issued invoice, which cannot be edited
// there, as the payment dialog's own `issued` reads it; "Edit" for every other
// row, a refund's and an expense's included. Transactions and the Book name it
// alike (system_3 #14322, UX walk 2026-12-14 AM.2: the Book said "Edit").
export function doorWord(row) {
  const p = row.payment;
  if (!p) return 'Edit';
  const inv = p.invoice;
  const issued = (inv && inv.status === 'issued') || (!inv && !!p.on_issued_invoice);
  return issued ? 'Open' : 'Edit';
}

// A following row's door, named for where it leads (system_3 #12350, ruling
// 6): "Edit the payment this refund follows: 3 Oct 2026 · Mara Esempio".
// Transactions and the Book name it alike.
export function followsDoorName(row) {
  const noun = { [REFUND_PAID]: 'refund', [REVERSAL]: 'reversal', [REVERSAL_RETURNED]: 'return' }[row.refund.kind] || 'refund';
  return `Edit the payment this ${noun} follows: ${writtenDay(row.follows.paid_on)} · ${row.who || '—'}`;
}

// The Book's rows for the refunds and reversals of the payments it counts
// (system_3 #12350, ruling 8): each in its own month, with the amount it
// counts, in Out with its minus, or in In for a return. A row that counts for
// nothing is not listed: the Book lists what counts (case P). A row of a
// payment not in euros is listed as its payment is, and counted only when
// `counted` says so.
export function bookFollowingRows(payments, paypalRows, counted) {
  return followingRows(payments, paypalRows)
    .filter((r) => r.changeCents !== 0)
    .map((r) => ({
      key: r.key,
      id: r.id,
      type: r.changeCents > 0 ? 'out' : 'in',
      direction: r.changeCents > 0 ? 'out' : 'in',
      paid_on: r.paid_on,
      created_at: r.created_at,
      who: r.who,
      what: r.what,
      source: r.source,
      categoryLabel: r.categoryLabel,
      category: FOLLOWS_CATEGORY,
      issuedInvoice: { number: '', line: '' },
      amount_cents: Math.abs(r.changeCents),
      currency: r.currency,
      counted: counted(r.follows),
      follows: r.follows,
      refund: r.refund,
    }));
}
