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
