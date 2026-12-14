import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countRefundRows, keptCents, monthLeftOutLine, nothingKept, nothingKeptCaption, sortRefundRows } from '../../src/components/invoicing/refundRows.js';

/** system_3 #12350 ruling 3, as a unit: the client's counting rule for PayPal
 *  refund and reversal rows runs the spec's case table. The table is a copy of
 *  aspirant-server's server/handlers/testdata/paypal_rows_cases.json, which
 *  the server's countPayPalRows runs, so both sides count one way. No page is
 *  opened. Every amount is the spec's own. */

type Row = { transaction_id: string; kind: string; paid_on: string; amount_cents: number };
type Case = {
  case: string;
  name: string;
  payment: { paid_on: string; amount_cents: number };
  payment_counts: boolean;
  rows: Row[];
  counted: Array<{ paid_on: string; kind: string; change_cents: number }>;
  months: Record<string, { in_cents: number; out_cents: number }>;
  kept_cents: number;
  refunded_plus_reversed_cents: number;
};

const table: { cases: Case[] } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'paypal_rows_cases.json'), 'utf8'));

test.describe('#12350 the counting rule, on the spec\'s case table', () => {
  test('the table holds cases A to S and L', () => {
    expect(table.cases.map((c) => c.case).sort()).toEqual(
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S'],
    );
  });

  for (const c of table.cases) {
    test(`case ${c.name}`, () => {
      const got = countRefundRows(c.payment.amount_cents, c.rows);
      expect(got.rows.map((r) => ({ paid_on: r.row.paid_on, kind: r.row.kind, change_cents: r.changeCents }))).toEqual(c.counted);
      expect(got.keptCents).toBe(c.kept_cents);
      // Ruling 10 reads the same Kept, and a payment with nothing kept is
      // the one the server refuses to invoice (system_3 #13056).
      const p = { gross_cents: c.payment.amount_cents };
      expect(keptCents(p, c.rows)).toBe(c.kept_cents);
      expect(nothingKept(p, c.rows)).toBe(c.kept_cents === 0);
      expect(got.refundedPlusReversedCents).toBe(c.refunded_plus_reversed_cents);

      // The months the payment and its rows add up to, while the payment
      // counts (case B: it does not, and nothing is added).
      const months: Record<string, { in_cents: number; out_cents: number }> = {};
      const add = (day: string, inCents: number, outCents: number) => {
        const m = (months[day.slice(0, 7)] ||= { in_cents: 0, out_cents: 0 });
        m.in_cents += inCents;
        m.out_cents += outCents;
      };
      if (c.payment_counts) {
        add(c.payment.paid_on, c.payment.amount_cents, 0);
        for (const r of got.rows) {
          if (r.changeCents > 0) add(r.row.paid_on, 0, r.changeCents);
          else if (r.changeCents < 0) add(r.row.paid_on, -r.changeCents, 0);
        }
      }
      for (const [k, v] of Object.entries(months)) if (!v.in_cents && !v.out_cents) delete months[k];
      expect(months).toEqual(c.months);
    });
  }

  test('on one day: Reversals, then Reversals returned, then Refunds paid, each by PayPal id', () => {
    const day = '2026-11-20';
    const rows = [
      { transaction_id: 'B', kind: 'refund_paid', paid_on: day, amount_cents: 1 },
      { transaction_id: 'A', kind: 'refund_paid', paid_on: day, amount_cents: 1 },
      { transaction_id: 'Z', kind: 'reversal_returned', paid_on: day, amount_cents: 1 },
      { transaction_id: 'Y', kind: 'reversal', paid_on: day, amount_cents: 1 },
      { transaction_id: 'X', kind: 'refund_paid', paid_on: '2026-11-19', amount_cents: 1 },
    ];
    expect(sortRefundRows(rows).map((r) => r.transaction_id)).toEqual(['X', 'Y', 'Z', 'A', 'B']);
    expect(rows.map((r) => r.transaction_id)).toEqual(['B', 'A', 'Z', 'Y', 'X']);
  });

  test('a day the server sends as a timestamp sorts as its day', () => {
    const got = countRefundRows(12000, [
      { transaction_id: 'R1', kind: 'refund_paid', paid_on: '2026-11-20T00:00:00Z', amount_cents: 3000 },
      { transaction_id: 'V1', kind: 'reversal', paid_on: '2026-11-20', amount_cents: 12000 },
    ]);
    expect(got.rows.map((r) => [r.row.transaction_id, r.changeCents])).toEqual([['V1', 12000], ['R1', 0]]);
  });

  test('a payment with no rows keeps all of it', () => {
    expect(countRefundRows(12000, [])).toEqual({ rows: [], takenBackCents: 0, keptCents: 12000, refundedPlusReversedCents: 0 });
  });

  test('#13056 Kept with no rows is the whole amount', () => {
    expect(keptCents({ gross_cents: 12000 }, [])).toBe(12000);
    expect(keptCents({ gross_cents: 12000 }, undefined)).toBe(12000);
    expect(nothingKept({ gross_cents: 12000 }, [])).toBe(false);
  });

  test('#13056 the held buttons\' reason, in each form (design ack c91130)', () => {
    expect(nothingKeptCaption(1, 1)).toBe('This payment was refunded or reversed in full, so there is nothing to invoice.');
    expect(nothingKeptCaption(1, 1, true)).toBe('This payment was refunded or reversed in full, so there is nothing to invoice.');
    expect(nothingKeptCaption(1, 2)).toBe('1 of the 2 selected was refunded or reversed in full, so there is nothing to invoice. Deselect it to create or generate invoices.');
    expect(nothingKeptCaption(2, 3)).toBe('2 of the 3 selected were refunded or reversed in full, so there is nothing to invoice for them. Deselect them to create or generate invoices.');
    expect(nothingKeptCaption(1, 2, true)).toBe('1 of the 2 selected was refunded or reversed in full. Deselect it to invoice these.');
    expect(nothingKeptCaption(2, 3, true)).toBe('2 of the 3 selected were refunded or reversed in full. Deselect them to invoice these.');
  });

  test('#13056 the month\'s line', () => {
    expect(monthLeftOutLine('October 2026', 0, 0)).toBe('');
    expect(monthLeftOutLine('October 2026', 1, 0)).toBe('Nothing to invoice in October 2026: its 1 paid-work payment was refunded or reversed in full.');
    expect(monthLeftOutLine('October 2026', 2, 0)).toBe('Nothing to invoice in October 2026: its 2 paid-work payments were refunded or reversed in full.');
    expect(monthLeftOutLine('October 2026', 1, 1)).toBe('Every paid-work payment in October 2026 has an invoice or was refunded or reversed in full.');
  });
});
