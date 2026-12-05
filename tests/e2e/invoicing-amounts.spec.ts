import { test, expect } from '@playwright/test';
import { readAmount, showAmount } from '../../src/components/invoicing/amounts.js';

// The one reader and printer for every amount field of the invoices app
// (system_3 #12311, design ack c84933). The client has no unit runner, so the
// module is tested through this one, as invoicing-payer-match.spec.ts does.
// No page is opened.

const DIGITS = 'Enter the amount in digits, for example 350,00.';
const MINUS = 'Enter the amount without a minus sign.';
const PLACES = 'Use at most two digits after the comma.';
const Q_DIGITS = 'Enter the quantity in digits, for example 2,5.';
const Q_MINUS = 'Enter the quantity without a minus sign.';
const Q_PLACES = 'Use at most three digits after the comma.';

const money: Array<[string, number]> = [
  // Both marks: the last is the decimal mark, the other groups thousands.
  ['1.250,00', 125000],
  ['1,250.00', 125000],
  ['1.234.567,89', 123456789],
  // A space only before a group of three.
  ['1 250,00', 125000],
  ['1 250', 125000],
  ['1 250,00', 125000],
  ['1 250,00', 125000],
  // One "€" before or after.
  ['85 €', 8500],
  ['85€', 8500],
  ['€85', 8500],
  ['€ 85', 8500],
  ['€1.250,00', 125000],
  ['1.250,00 €', 125000],
  // One mark followed by one or two digits is the decimal mark.
  ['12,5', 1250],
  ['350,00', 35000],
  ['1250.00', 125000],
  ['1.250,5', 125050],
  ['0.5', 50],
  ['1,5', 150],
  ['1.25', 125],
  [',50', 50],
  // One kind of mark several times groups thousands.
  ['1.234.567', 123456700],
  ['1.000.000', 100000000],
  // Digits alone are whole euros; 0 is 0 (the dialogs say "above zero").
  ['85', 8500],
  ['0', 0],
  ['  19,50  ', 1950],
];

const moneyRefused: Array<[string, string]> = [
  ['1.250', '“1.250” can be read two ways. Write 1250 or 1,25.'],
  ['1,250', '“1,250” can be read two ways. Write 1250 or 1,25.'],
  ['€1.250', '“€1.250” can be read two ways. Write 1250 or 1,25.'],
  ['12,345', '“12,345” can be read two ways. Write 12345, or the amount with two digits after the comma.'],
  ['1,333', '“1,333” can be read two ways. Write 1333, or the amount with two digits after the comma.'],
  ['999.990', '“999.990” can be read two ways. Write 999990 or 999,99.'],
  // Too many digits after the mark: a whole part of 0, or of four digits.
  ['0,125', PLACES],
  ['1250.000', PLACES],
  ['1,2345', PLACES],
  ['1.250,000', PLACES],
  // Everything else: a space that is not before three digits, groups that
  // are not threes, a mark with nothing after it, letters, two "€".
  ['12 50', DIGITS],
  ['1.25,00', DIGITS],
  ['12.34.56', DIGITS],
  ['1.2345.678', DIGITS],
  ['5,', DIGITS],
  ['5.', DIGITS],
  ['abc', DIGITS],
  ['12a', DIGITS],
  ['€€85', DIGITS],
  ['85 EUR', DIGITS],
  ['1.250,00.', DIGITS],
  ['1  250', DIGITS],
  ['', DIGITS],
  ['   ', DIGITS],
  // A minus sign, wherever the "€" stands.
  ['-5', MINUS],
  ['−5', MINUS],
  ['-€5', MINUS],
  ['€-5', MINUS],
  ['-1.250,00 €', MINUS],
];

const quantity: Array<[string, number]> = [
  // A single mark stays the decimal mark, with up to three digits (review
  // points 1 and 8): never two-way.
  ['1', 1000],
  ['2,5', 2500],
  ['2.5', 2500],
  ['1.250', 1250],
  ['1,250', 1250],
  ['1,333', 1333],
  ['12,345', 12345],
  ['0,125', 125],
  ['1250.000', 1250000],
  // Thousands marks as money takes them (Q2).
  ['1.250,5', 1250500],
  ['1 250', 1250000],
  ['1.234.567', 1234567000],
  [',5', 500],
  ['0', 0],
];

const quantityRefused: Array<[string, string]> = [
  ['1,2345', Q_PLACES],
  ['2 €', Q_DIGITS],
  ['€2', Q_DIGITS],
  ['12 50', Q_DIGITS],
  ['5,', Q_DIGITS],
  ['abc', Q_DIGITS],
  ['', Q_DIGITS],
  ['-1', Q_MINUS],
];

test.describe('#12311 readAmount: money', () => {
  for (const [typed, cents] of money) {
    test(`"${typed}" is ${cents} cents`, () => {
      expect(readAmount(typed, 'money')).toEqual({ value: cents, refusal: null });
    });
  }
  for (const [typed, line] of moneyRefused) {
    test(`"${typed}" is refused: ${line}`, () => {
      expect(readAmount(typed, 'money')).toEqual({ value: null, refusal: line });
    });
  }
  test("the expense dialog's example is its own", () => {
    expect(readAmount('abc', 'money', { example: '45,99' }).refusal).toBe('Enter the amount in digits, for example 45,99.');
    expect(readAmount('-5', 'money', { example: '45,99' }).refusal).toBe(MINUS);
  });
});

test.describe('#12311 readAmount: quantity', () => {
  for (const [typed, milli] of quantity) {
    test(`"${typed}" is ${milli} thousandths`, () => {
      expect(readAmount(typed, 'quantity')).toEqual({ value: milli, refusal: null });
    });
  }
  for (const [typed, line] of quantityRefused) {
    test(`"${typed}" is refused: ${line}`, () => {
      expect(readAmount(typed, 'quantity')).toEqual({ value: null, refusal: line });
    });
  }
});

test.describe('#12311 showAmount', () => {
  test('money prints two decimals and a comma; a quantity as short as it can be', () => {
    expect(showAmount(1950, 'money')).toBe('19,50');
    expect(showAmount(2000, 'money')).toBe('20,00');
    expect(showAmount(125000, 'money')).toBe('1250,00');
    expect(showAmount(5, 'money')).toBe('0,05');
    expect(showAmount(0, 'money')).toBe('0,00');
    expect(showAmount(1000, 'quantity')).toBe('1');
    expect(showAmount(2500, 'quantity')).toBe('2,5');
    expect(showAmount(1333, 'quantity')).toBe('1,333');
    expect(showAmount(125, 'quantity')).toBe('0,125');
  });

  // Review point 2: every string the printer prints reads back unchanged, for
  // cents and for thousandths. Every value up to 100 000 minor units, and a
  // spread of larger ones.
  test('the round trip: every printed value reads back as itself', () => {
    const values: number[] = [];
    for (let n = 0; n <= 100000; n++) values.push(n);
    for (let n = 100000; n <= 1e10; n = n * 3 + 7) values.push(n);
    for (const kind of ['money', 'quantity'] as const) {
      const wrong = values.filter((n) => readAmount(showAmount(n, kind), kind).value !== n);
      expect(wrong.slice(0, 5), `${kind}: values that do not come back`).toEqual([]);
    }
  });
});
