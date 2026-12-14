// The fees taken from payments, as the Book counts them (system_3 #12411,
// designed on #12382; operator c76633 on #11498: "Show each month's fees as
// one Out line, "PayPal fees""). One helper for every sum the tab shows: the
// month's fee rows, the month heads and the chart read `feeRowsByMonth`, the
// period lines read `feeCentsWithin`. The server's CSV counts the same way
// (aspirant-server `bookFeesByMonth`), and both run the epic's 20 cases.

import { MONTHS_SHORT } from './days.js';

// The providers whose fees the Book counts, in the order their rows stand
// (ruling 5): PayPal, then N26. This is the ruling's own list, not
// api.js's SOURCE_LABELS, which lists N26 first. A payment of any other
// source adds no fee, whatever it stores, and so does one entered by hand
// (source "manual"), also when its method is PayPal (ruling 1).
export const FEE_PROVIDERS = Object.freeze([
  Object.freeze({ source: 'paypal', label: 'PayPal fees' }),
  Object.freeze({ source: 'n26', label: 'N26 fees' }),
]);

// What the provider took from a payment, as a positive amount. PayPal rows
// store the fee negative and N26 rows positive (system_3 #12273 item 2), so
// the absolute value reads both as one. The stored net is never read, so a
// fee larger than its payment counts in full (case Q).
export function feeOf(payment) {
  return Math.abs(Number(payment && payment.fee_cents) || 0);
}

// The fee a payment adds to the Book: its fee when its source is one of
// FEE_PROVIDERS, else none.
export function bookFeeOf(payment) {
  return FEE_PROVIDERS.some((p) => p.source === payment.source) ? feeOf(payment) : 0;
}

// "Oct 2026" for "2026-10": the app's day spelling without the day. A fee
// row is a month's sum and has no day (ruling 5).
export function writtenMonth(key) {
  const m = /^(\d{4})-(\d{2})/.exec(String(key || ''));
  const month = m && MONTHS_SHORT[Number(m[2]) - 1];
  return month ? `${month} ${m[1]}` : '';
}

// The fee rows of each month, keyed "YYYY-MM", each month's in FEE_PROVIDERS
// order. `payments` are the payments the Book counts: money in, a counted
// category, in euros (ruling 2). So a fee counts when its payment counts, in
// the month of its day, whatever expense categories the selection counts.
// A month with no fee has no row.
export function feeRowsByMonth(payments) {
  const sums = new Map();
  for (const p of payments) {
    const cents = bookFeeOf(p);
    if (!cents) continue;
    const key = `${String(p.paid_on).slice(0, 7)}|${p.source}`;
    const s = sums.get(key) || { cents: 0, count: 0 };
    s.cents += cents;
    s.count += 1;
    sums.set(key, s);
  }
  const byMonth = new Map();
  const months = [...new Set([...sums.keys()].map((k) => k.slice(0, 7)))];
  for (const month of months) {
    const rows = [];
    for (const provider of FEE_PROVIDERS) {
      const s = sums.get(`${month}|${provider.source}`);
      if (!s) continue;
      rows.push({
        key: `fee-${provider.source}-${month}`,
        type: 'fee',
        direction: 'out',
        fee: true,
        source: provider.source,
        paid_on: month,
        who: provider.label,
        what: `taken from ${s.count} payment${s.count === 1 ? '' : 's'}`,
        payments: s.count,
        categoryLabel: s.count === 1 ? 'Follows its payment' : 'Follows its payments',
        amount_cents: s.cents,
        currency: 'EUR',
        // Every total skips a row whose counted is not true (#12258).
        counted: true,
      });
    }
    byMonth.set(month, rows);
  }
  return byMonth;
}

// The fees of the counted payments whose day passes `within(day)`, each by
// its own payment's day: a period line adds a fee as it adds its payment,
// and never a month's fee row whole (ruling 6, case S).
export function feeCentsWithin(payments, within) {
  let cents = 0;
  for (const p of payments) {
    if (within(String(p.paid_on || '').slice(0, 10))) cents += bookFeeOf(p);
  }
  return cents;
}
