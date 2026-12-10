import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { comparedMonths } from '../../src/components/invoicing/chartCaption.js';
import { formatMoney } from '../../src/components/invoicing/api.js';

/** Invoices app (system_3 #12363, ruled by design task #12361): the part of
 *  the two bar charts' captions that compares the months. Every state of the
 *  ruling's acceptance table, fixtures/chart_captions.json (a copy of the
 *  design task's captions.json, 37 states), goes through the one function
 *  both charts call, and must give the ruled sentences exactly. Among them:
 *  - S26: four tied months are counted, not named;
 *  - S27: a month after the current one is compared like any other;
 *  - S32: "the current month is above them" is tested before "there is only
 *    one" (the first invoice ever issued);
 *  - S33: the current month is tested against every other month, later ones
 *    included. */

interface State {
  id: string;
  what: string;
  first_month: string;
  values: number[];
  current_index: number;
  unit: 'money' | 'count';
  caption: string;
}

const STATES: State[] = JSON.parse(readFileSync(new URL('./fixtures/chart_captions.json', import.meta.url), 'utf8'));

function axis(first: string, length: number): string[] {
  let [y, m] = first.split('-').map(Number);
  const out: string[] = [];
  for (let i = 0; i < length; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

// As InvoicesChart.vue writes each chart's figures.
const FORMATS = {
  money: (v: number) => formatMoney(Math.round(v * 100)),
  count: (v: number) => `${v} invoice${v === 1 ? '' : 's'}`,
};

test.describe('#12363 the months a bar chart caption compares', () => {
  test('the table holds the 37 ruled states', () => {
    expect(STATES.map((s) => s.id)).toEqual(Array.from({ length: 37 }, (_, i) => `S${i + 1}`));
  });

  for (const s of STATES) {
    test(`${s.id}: ${s.what}`, () => {
      const months = axis(s.first_month, s.values.length);
      expect(comparedMonths({ values: s.values, months, currentIndex: s.current_index, fmt: FORMATS[s.unit] })).toBe(s.caption);
    });
  }

  test('an empty axis says nothing', () => {
    expect(comparedMonths({ values: [], months: [], currentIndex: -1, fmt: FORMATS.count })).toBe('');
  });
});
