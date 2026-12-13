import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app, system_3 #12350-B2 (#13054): the refund and reversal rows
 *  stored from PayPal files on Transactions (ruling 6), the payment's line
 *  and the dialog's list (ruling 7, with ruling 1's fixed Method and
 *  Reference), and Remove, Restore and Delete for good (ruling 11). Every
 *  call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered FIRST so nothing reaches the live server.
 *
 *  The epic's figures: payment P €120.00 on 2026-10-03, row R a Refund paid
 *  of €30.00 on 2026-11-12. With EVIDENCE_DIR set, the Select all captures
 *  are saved there. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  removed: Json[];
  rows: Json[];
  /** The status /paypal-rows answers with, 200 unless set. */
  rowsStatus?: number;
  /** While set, /paypal-rows waits for it before answering. */
  rowsHeld?: Promise<void>;
  requests: Array<{ method: string; path: string }>;
}

const P_ID = 7;
const P_TXN = '1AB23456CD789012E';
const R_TXN = '4XY12345AB678901C';

const paymentP = (over: Json = {}) => ({
  id: P_ID, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: P_TXN, shown_reference: P_TXN,
  paid_on: '2026-10-03T00:00:00Z', created_at: '2026-10-04T09:00:00Z', currency: 'EUR', gross_cents: 12000,
  sender_name: 'Mara Esempio', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: null,
  invoice: null, on_issued_invoice: false, ...over,
});

const payment = (id: number, day: string, over: Json = {}) => ({
  id, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: `9PAY${id}0000000000`, shown_reference: `9PAY${id}0000000000`,
  paid_on: `${day}T00:00:00Z`, created_at: `${day}T09:00:00Z`, currency: 'EUR', gross_cents: 5000,
  sender_name: `Payer ${id}`, sender_email: '', note: 'Sketch', category: 'paid_work', client_id: null,
  invoice: null, on_issued_invoice: false, ...over,
});

let rowSeq = 0;
// A stored row; `day` is YYYY-MM-DD, and `at` the time it was entered.
const row = (txn: string, kind: string, day: string, cents: number, paymentId: number | null = P_ID, at = '10:00:00') => ({
  id: ++rowSeq, transaction_id: txn, reference_txn_id: P_TXN, kind,
  paid_on: `${day}T00:00:00Z`, created_at: `${day}T${at}Z`, currency: 'EUR', amount_cents: cents, fee_cents: 0,
  payment_id: paymentId,
});

const refundR = () => row(R_TXN, 'refund_paid', '2026-11-12', 3000);

function newFake(over: Partial<Fake> = {}): Fake {
  return { payments: [paymentP()], removed: [], rows: [refundR()], requests: [], ...over };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payments' && method === 'GET') {
      return json(route, 200, { payments: url.searchParams.get('removed') ? fake.removed : fake.payments });
    }
    if (path === '/invoicing/paypal-rows' && method === 'GET') {
      if (fake.rowsHeld) await fake.rowsHeld;
      if (fake.rowsStatus && fake.rowsStatus !== 200) return json(route, fake.rowsStatus, { error: { code: 'internal', message: 'down' } });
      return json(route, 200, { rows: fake.rows });
    }
    if (path === '/invoicing/book/selection') {
      return json(route, 200, { selection: { preset: 'work_only', income: ['paid_work'], expense_all: true, expense: [] }, presets: [] });
    }
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake, width = 1440): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

const refundRow = (page: Page, txn = R_TXN) => page.locator(`[data-test="refund-row"][data-txn="${txn}"]`);
const paymentRow = (page: Page, txn = P_TXN) => page.locator(`[data-test="payment-row"][data-txn="${txn}"]`);

// Opens every month fold that is closed, so the whole list is in view.
async function openAllMonths(page: Page): Promise<void> {
  const groups = page.locator('[data-test="ledger-group"]');
  for (let i = 0; i < (await groups.count()); i += 1) {
    const g = groups.nth(i);
    if (!(await g.evaluate((el) => (el as HTMLDetailsElement).open))) await g.locator('[data-test="ledger-group-summary"]').click();
  }
}

// The lines a label's text is drawn on, from its text nodes' client rects
// (the checkbox's own box is not text, so it is not counted).
const linesOf = (el: Locator) =>
  el.evaluate((node) => {
    const tops = new Set<number>();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent || !t.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.top));
    }
    return tops.size;
  });

// The epic's case table (#12350), one payment per case: P €120.00 on
// 2026-10-03, and each case's rows. Kinds: Refund paid, Reversal, Reversal
// returned.
const RP = 'refund_paid';
const RV = 'reversal';
const RT = 'reversal_returned';
type Case = { letter: string; rows: Array<[string, string, number]>; line: string; over: boolean; category?: string };
const CASES: Case[] = [
  { letter: 'A', rows: [[RP, '2026-11-12', 3000]], line: '€30.00 refunded on 12 Nov 2026', over: false },
  { letter: 'V', rows: [[RV, '2026-11-20', 5000]], line: '€50.00 reversed on 20 Nov 2026', over: false },
  { letter: 'C', rows: [[RP, '2026-11-12', 12000]], line: 'Refunded in full on 12 Nov 2026', over: false },
  { letter: 'D', rows: [[RV, '2026-10-20', 12000]], line: 'Reversed in full on 20 Oct 2026', over: false },
  { letter: 'L', rows: [[RP, '2026-11-12', 15000]], line: 'Refunded in full on 12 Nov 2026', over: true },
  { letter: 'E', rows: [[RP, '2026-11-12', 3000], [RP, '2026-12-01', 2000]], line: '€50.00 refunded or reversed, last change 1 Dec 2026', over: false },
  { letter: 'F', rows: [[RP, '2026-11-12', 3000], [RV, '2026-11-20', 12000]], line: 'Refunded or reversed in full, last change 20 Nov 2026', over: true },
  { letter: 'G', rows: [[RV, '2026-11-20', 12000], [RP, '2026-11-12', 3000]], line: 'Refunded or reversed in full, last change 20 Nov 2026', over: true },
  { letter: 'H', rows: [[RV, '2026-11-20', 12000], [RT, '2026-12-05', 12000]], line: 'Reversed and returned, last change 5 Dec 2026', over: false },
  { letter: 'I', rows: [[RP, '2026-11-12', 3000], [RV, '2026-11-20', 12000], [RT, '2026-12-05', 12000]], line: '€30.00 refunded or reversed, last change 5 Dec 2026', over: false },
  { letter: 'K', rows: [[RT, '2026-12-05', 12000]], line: '', over: false },
  { letter: 'N', rows: [[RP, '2026-11-12', 3000], [RV, '2026-11-20', 9000], [RT, '2026-12-05', 9000]], line: '€30.00 refunded or reversed, last change 5 Dec 2026', over: false },
  { letter: 'P', rows: [[RV, '2026-11-20', 12000], [RP, '2026-12-01', 3000]], line: 'Refunded or reversed in full, last change 1 Dec 2026', over: true },
  { letter: 'Q', rows: [[RV, '2026-11-20', 12000], [RT, '2026-12-05', 12000], [RV, '2027-01-10', 12000]], line: 'Refunded or reversed in full, last change 10 Jan 2027', over: false },
  { letter: 'R', rows: [[RT, '2026-11-20', 12000], [RV, '2026-12-05', 12000]], line: 'Refunded or reversed in full, last change 5 Dec 2026', over: false },
  { letter: 'S', rows: [[RV, '2026-11-10', 12000], [RT, '2026-11-20', 12000], [RP, '2026-11-20', 3000]], line: '€30.00 refunded or reversed, last change 20 Nov 2026', over: false },
  { letter: 'Z', rows: [], line: '', over: false },
];
const OVER_COUNTED = 'Its refunds and reversals come to €150.00 now, more than the payment of €120.00. The Book counts €120.00 of them. Check it in PayPal.';
const OVER_UNCOUNTED = 'Its refunds and reversals come to €150.00 now, more than the payment of €120.00. Check it in PayPal.';

const caseTxn = (letter: string) => `1CASE${letter}000000000000`.slice(0, 17);
const caseRowTxn = (letter: string, i: number) => `5ROW${letter}${i}000000000000`.slice(0, 17);
function caseFake(cases: Case[], over: Json = {}): Fake {
  const payments: Json[] = [];
  const rows: Json[] = [];
  cases.forEach((c, n) => {
    const id = 100 + n;
    payments.push(paymentP({ id, transaction_id: caseTxn(c.letter), shown_reference: caseTxn(c.letter), sender_name: `Case ${c.letter}`, category: c.category || 'paid_work', ...over }));
    c.rows.forEach(([kind, day, cents], i) => rows.push(row(caseRowTxn(c.letter, i), kind, day, cents, id)));
  });
  return newFake({ payments, rows });
}

test.describe('#13054 refund and reversal rows on Transactions', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test('ruling 6: the row is a row of its own, in its own month, with no checkbox', async ({ page }) => {
    await open(page, newFake());
    const r = refundRow(page);
    await expect(r).toHaveCount(1);
    await expect(r.locator('[data-test="row-who"]')).toHaveText('Mara Esempio');
    await expect(r.locator('[data-test="row-what"]')).toHaveText('Refund paid, payment of 3 Oct 2026');
    await expect(r.locator('[data-test="row-source"]')).toHaveText('PayPal');
    await expect(r.locator('[data-test="row-category"]')).toHaveText('Follows its payment');
    await expect(r.locator('[data-test="row-amount"]')).toHaveText('-€30.00');
    await expect(r.locator('[data-test="row-amount"]')).toHaveClass(/out-amount/);
    await expect(r.locator('[data-test="payment-select"]')).toHaveCount(0);
    await expect(r.locator('[data-test="payment-select-gutter"]')).toHaveCount(1);
    await expect(r.locator('[data-test="row-invoice-state"]')).toHaveCount(0);
    await expect(r.locator('[data-test="row-generate"]')).toHaveCount(0);
    // P is Paid work and the Book counts it, so R counts in full: no flag.
    await expect(r.locator('[data-test="row-not-in-book"]')).toHaveCount(0);
    await expect(r.locator('[data-test="row-book-part"]')).toHaveCount(0);

    // The newest month, November, holds R alone: its fold counts it, and
    // nothing can be ticked.
    const nov = page.locator('[data-test="ledger-group"][data-group="2026-11"]');
    await expect(nov.locator('[data-test="ledger-group-summary"]')).toContainText('1 transaction');
    await expect(page.locator('[data-test="select-all-note"]')).toHaveText('None of the 1 shown can be selected: 1 follows its payment.');

    await openAllMonths(page);
    await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 1 of 2 shown · 1 follows its payment');
    // Select all ticks P alone.
    await page.locator('[data-test="select-all-shown"] input[type="checkbox"]').check();
    await expect(paymentRow(page).locator('[data-test="payment-select"] input')).toBeChecked();
  });

  test('ruling 6: Select all, plural, and none-can-be-ticked with both reasons', async ({ page }) => {
    const issued = (id: number, day: string) => payment(id, day, { invoice: { id, status: 'issued', invoice_number: `2026-00${id}` }, on_issued_invoice: true });
    const rows = [row('5RF00000000000001', RP, '2026-11-12', 1000), row('6RV00000000000002', RV, '2026-11-20', 2000)];
    await open(page, newFake({ payments: [paymentP({ paid_on: '2026-11-02T00:00:00Z' }), payment(9, '2026-11-25'), issued(4, '2026-11-26')], rows }));
    await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 2 of 5 shown · 1 invoiced · 2 follow their payments');

    await open(page, newFake({ payments: [issued(4, '2026-11-26'), issued(5, '2026-11-27'), paymentP({ paid_on: '2026-10-28T00:00:00Z', on_issued_invoice: true, invoice: { id: 6, status: 'issued', invoice_number: '2026-006' } })] }));
    await expect(page.locator('[data-test="select-all-note"]')).toHaveText('None of the 3 shown can be selected: 2 invoiced · 1 follows its payment.');
    // Without a row the old sentence stands.
    await open(page, newFake({ payments: [issued(4, '2026-11-26')], rows: [] }));
    await expect(page.locator('[data-test="select-all-note"]')).toHaveText('All 1 shown are invoiced, so none can be selected.');
  });

  test("ruling 7: the payment's line in each of its states, and the second line", async ({ page }) => {
    await open(page, caseFake(CASES));
    await openAllMonths(page);
    for (const c of CASES) {
      const p = paymentRow(page, caseTxn(c.letter));
      await expect(p, c.letter).toHaveCount(1);
      if (c.line) await expect(p.locator('[data-test="payment-follow-line"]'), c.letter).toHaveText(c.line);
      else await expect(p.locator('[data-test="payment-follow-line"]'), c.letter).toHaveCount(0);
      if (c.over) await expect(p.locator('[data-test="payment-follow-over"]'), c.letter).toHaveText(OVER_COUNTED);
      else await expect(p.locator('[data-test="payment-follow-over"]'), c.letter).toHaveCount(0);
    }
  });

  test("ruling 7: the second line leaves the Book's sentence out while the payment does not count", async ({ page }) => {
    const f = CASES.find((c) => c.letter === 'F')!;
    await open(page, caseFake([f], { category: 'uncategorised' }));
    await openAllMonths(page);
    await expect(paymentRow(page, caseTxn('F')).locator('[data-test="payment-follow-over"]')).toHaveText(OVER_UNCOUNTED);
  });

  test("ruling 7: the dialog's list and Kept, the door, and the imported lead", async ({ page }) => {
    await open(page, newFake());
    await openAllMonths(page);
    await expect(paymentRow(page).locator('[data-test="payment-follow-line"]')).toHaveText('€30.00 refunded on 12 Nov 2026');
    await expect(paymentRow(page).locator('[data-test="payment-follow-over"]')).toHaveCount(0);

    // R's door opens P's dialog.
    const door = refundRow(page).locator('[data-test="refund-edit"]');
    await expect(door).toHaveText('Edit');
    await expect(door).toHaveAccessibleName('Edit the payment this refund follows: 3 Oct 2026 · Mara Esempio');
    await door.click();
    const facts = page.locator('[data-test="edit-facts"]');
    await expect(facts).toBeVisible();
    await expect(facts.locator('[data-test="edit-row-fact"] dt')).toHaveText(['Refund paid']);
    await expect(facts.locator('[data-test="edit-row-fact"] dd')).toHaveText([`-€30.00 on 12 Nov 2026 · PayPal ${R_TXN}`]);
    await expect(facts.locator('[data-test="edit-kept"] dt')).toHaveText('Kept');
    await expect(facts.locator('[data-test="edit-kept"] dd')).toHaveText('€90.00 of €120.00');
    // The rows come after Amount.
    await expect(facts.locator('dt')).toContainText(['Date received', 'Amount', 'Refund paid', 'Kept']);
    await expect(page.locator('[data-test="edit-imported-rows-lead"]')).toHaveText(
      "Delete the removed payment for good first, then give the new entry PayPal's transaction id as its reference and import the PayPal file again, so its refund or reversal follows it.",
    );
    // Ruling 11: the armed Remove says the rows go with it.
    await page.locator('[data-test="edit-remove"]').click();
    await expect(page.locator('[data-test="edit-remove-rows"]')).toHaveText('Its refunds and reversals go with it.');
  });

  test("ruling 7: the dialog lists a return with no sign", async ({ page }) => {
    const h = CASES.find((c) => c.letter === 'H')!;
    await open(page, caseFake([h]));
    await openAllMonths(page);
    await paymentRow(page, caseTxn('H')).locator('[data-test="payment-edit"]').click();
    const facts = page.locator('[data-test="edit-facts"]');
    await expect(facts.locator('[data-test="edit-row-fact"] dt')).toHaveText(['Reversal', 'Reversal returned']);
    await expect(facts.locator('[data-test="edit-row-fact"] dd')).toHaveText([
      `-€120.00 on 20 Nov 2026 · PayPal ${caseRowTxn('H', 0)}`,
      `€120.00 on 5 Dec 2026 · PayPal ${caseRowTxn('H', 1)}`,
    ]);
    await expect(facts.locator('[data-test="edit-kept"] dd')).toHaveText('€120.00 of €120.00');
  });

  test('ruling 6: the what line in its three forms, the ink, and the flags', async ({ page }) => {
    const f = CASES.find((c) => c.letter === 'F')!;
    const h = CASES.find((c) => c.letter === 'H')!;
    const pc = CASES.find((c) => c.letter === 'P')!;
    await open(page, caseFake([f, h, pc]));
    await openAllMonths(page);
    const what = (txn: string) => refundRow(page, txn).locator('[data-test="row-what"]');
    await expect(what(caseRowTxn('F', 0))).toHaveText('Refund paid, payment of 3 Oct 2026');
    await expect(what(caseRowTxn('F', 1))).toHaveText('Reversal, payment of 3 Oct 2026');
    await expect(what(caseRowTxn('H', 1))).toHaveText('Reversal returned, payment of 3 Oct 2026');
    const ret = refundRow(page, caseRowTxn('H', 1)).locator('[data-test="row-amount"]');
    await expect(ret).toHaveText('€120.00');
    await expect(ret).toHaveClass(/in-amount/);
    await expect(refundRow(page, caseRowTxn('F', 1)).locator('[data-test="row-amount"]')).toHaveText('-€120.00');
    // Case F: the refund counts in full, the reversal for the €90.00 left.
    await expect(refundRow(page, caseRowTxn('F', 0)).locator('[data-test="row-book-part"]')).toHaveCount(0);
    await expect(refundRow(page, caseRowTxn('F', 0)).locator('[data-test="row-not-in-book"]')).toHaveCount(0);
    await expect(refundRow(page, caseRowTxn('F', 1)).locator('[data-test="row-book-part"]')).toHaveText('In the Book for €90.00');
    // Case P: the refund after a full reversal counts for nothing.
    await expect(refundRow(page, caseRowTxn('P', 1)).locator('[data-test="row-not-in-book"]')).toHaveText('Not in the Book');
    await expect(refundRow(page, caseRowTxn('P', 1)).locator('[data-test="row-book-part"]')).toHaveCount(0);
    await expect(refundRow(page, caseRowTxn('P', 0)).locator('[data-test="row-not-in-book"]')).toHaveCount(0);
  });

  test('ruling 6: case B, a payment the Book does not count, leaves its row out of the Book too', async ({ page }) => {
    await open(page, newFake({ payments: [paymentP({ category: 'uncategorised' })] }));
    await openAllMonths(page);
    await expect(refundRow(page).locator('[data-test="row-not-in-book"]')).toHaveText('Not in the Book');
    await expect(paymentRow(page).locator('[data-test="row-not-in-book"]')).toHaveText('Not in the Book');
  });

  test('ruling 6: the list keeps its order, the day and then the row entered last', async ({ page }) => {
    // The return is entered last but has the lower id, so only an order by
    // entry puts it first; an order by id would put the reversal first.
    const ret = row('7RT00000000000003', RT, '2026-11-20', 12000, P_ID, '11:00:00');
    const rev = row('6RV00000000000002', RV, '2026-11-20', 12000, P_ID, '09:00:00');
    expect(ret.id).toBeLessThan(rev.id);
    const rows = [rev, ret];
    await open(page, newFake({ payments: [paymentP(), payment(9, '2026-11-20', { created_at: '2026-11-20T10:00:00Z' })], rows }));
    const nov = page.locator('[data-test="ledger-group"][data-group="2026-11"]');
    const keys = await nov.locator('[data-test="refund-row"], [data-test="payment-row"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-txn')));
    expect(keys).toEqual(['7RT00000000000003', '9PAY90000000000', '6RV00000000000002']);
  });

  test("ruling 6: readers that mean a payment do not count the row: the invoice filter's counts and the not-Paid-work caption", async ({ page }) => {
    await open(page, newFake({ payments: [paymentP({ paid_on: '2026-11-02T00:00:00Z' }), payment(9, '2026-11-25')] }));
    // November holds P, R and payment 9.
    await expect(refundRow(page)).toHaveCount(1);
    await page.locator('[data-test="invoice-filter"]').click();
    await expect(page.getByRole('option', { name: 'Not invoiced (2)', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'No invoice needed (0)', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    // Select all ticks the two payments, both Paid work: nothing held.
    await page.locator('[data-test="select-all-shown"] input[type="checkbox"]').check();
    await expect(page.locator('[data-test="create-invoice"]')).toBeEnabled();
    await expect(page.getByText(/not Paid work/)).toHaveCount(0);
  });

  test('ruling 6: the direction filter takes the row by its own direction', async ({ page }) => {
    await open(page, newFake());
    await page.locator('[data-test="direction-filter"]').getByText('Out', { exact: true }).click();
    await expect(refundRow(page)).toHaveCount(1);
    await expect(paymentRow(page)).toHaveCount(0);
    await page.locator('[data-test="direction-filter"]').getByText('In', { exact: true }).click();
    await expect(refundRow(page)).toHaveCount(0);
    await expect(paymentRow(page)).toHaveCount(1);
  });

  test('ruling 6: a category or an invoice state other than all hides the row', async ({ page }) => {
    await open(page, newFake());
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: /^Not invoiced/ }).click();
    await expect(paymentRow(page)).toHaveCount(1);
    await expect(refundRow(page)).toHaveCount(0);
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: /^All invoice/ }).click();
    await expect(refundRow(page)).toHaveCount(1);
    await page.locator('[data-test="category-filter"]').click();
    await page.getByRole('option', { name: 'Paid work', exact: true }).click();
    await expect(paymentRow(page)).toHaveCount(1);
    await expect(refundRow(page)).toHaveCount(0);
  });

  test('ruling 11: the bulk bar says the rows go, for one and for several', async ({ page }) => {
    const rows = [refundR(), row('5RF00000000000009', RP, '2026-11-14', 1000, 9)];
    await open(page, newFake({ payments: [paymentP(), payment(9, '2026-10-05'), payment(10, '2026-10-06')], rows }));
    await openAllMonths(page);
    // A payment with no row says nothing of rows.
    await paymentRow(page, '9PAY100000000000').locator('[data-test="payment-select"] input').check();
    await page.locator('[data-test="bulk-remove"]').click();
    await expect(page.getByText(/Refunds and reversals of the selected/)).toHaveCount(0);

    await open(page, newFake({ payments: [paymentP(), payment(9, '2026-10-05'), payment(10, '2026-10-06')], rows }));
    await openAllMonths(page);
    await paymentRow(page).locator('[data-test="payment-select"] input').check();
    await paymentRow(page, '9PAY90000000000').locator('[data-test="payment-select"] input').check();
    await page.locator('[data-test="bulk-remove"]').click();
    await expect(page.locator('[data-test="bulk-remove-consequence"]')).toContainText('Refunds and reversals of the selected payments go with them.');
  });

  test('ruling 11: one selected payment with a row', async ({ page }) => {
    await open(page, newFake());
    await openAllMonths(page);
    await paymentRow(page).locator('[data-test="payment-select"] input').check();
    await page.locator('[data-test="bulk-remove"]').click();
    await expect(page.locator('[data-test="bulk-remove-consequence"]')).toHaveText('Refunds and reversals of the selected payment go with it.');
  });

  test('ruling 11: with P removed its rows leave Transactions; the removed view shows its line, and Delete for good says what it deletes', async ({ page }) => {
    const f = CASES.find((c) => c.letter === 'F')!;
    const fake = caseFake([f]);
    fake.removed = fake.payments.map((p) => ({ ...p, removed_at: '2026-12-10T08:00:00Z' }));
    fake.payments = [];
    await open(page, fake);
    await expect(page.locator('[data-test="refund-row"]')).toHaveCount(0);
    await page.locator('[data-test="removed-show"]').click();
    const removed = page.locator('[data-test="removed-payment-row"]');
    await expect(removed.locator('[data-test="payment-follow-line"]')).toHaveText('Refunded or reversed in full, last change 20 Nov 2026');
    // A removed payment counts nowhere, so the Book's sentence is left out.
    await expect(removed.locator('[data-test="payment-follow-over"]')).toHaveText(OVER_UNCOUNTED);
    await removed.locator('[data-test="removed-select"] input').check();
    await page.locator('[data-test="removed-purge"]').click();
    await expect(page.locator('[data-test="removed-purge-rows"]')).toHaveText(
      'Its refunds and reversals are deleted with it. They come back if you enter the payment by hand with its PayPal transaction id as the reference and import the PayPal file again.',
    );
  });

  test('ruling 11: Delete for good of several', async ({ page }) => {
    const fake = caseFake([CASES[0], CASES[1]]);
    fake.removed = fake.payments.map((p) => ({ ...p, removed_at: '2026-12-10T08:00:00Z' }));
    fake.payments = [];
    await open(page, fake);
    await page.locator('[data-test="removed-show"]').click();
    const removed = page.locator('[data-test="removed-payment-row"]');
    await expect(removed).toHaveCount(2);
    for (let i = 0; i < 2; i += 1) await removed.nth(i).locator('[data-test="removed-select"] input').check();
    await page.locator('[data-test="removed-purge"]').click();
    await expect(page.locator('[data-test="removed-purge-rows"]')).toHaveText(
      'Refunds and reversals of these payments are deleted with them. They come back if you enter a payment by hand with its PayPal transaction id as the reference and import the PayPal file again.',
    );
  });

  test("ruling 1: a hand-entered payment's method and reference stay while a row follows it", async ({ page }) => {
    const manual = paymentP({ entry: 'manual', source: 'manual', method: 'paypal', reference: P_TXN, transaction_id: 'M-0000000000000007', shown_reference: '' });
    await open(page, newFake({ payments: [manual] }));
    await openAllMonths(page);
    await paymentRow(page, 'M-0000000000000007').locator('[data-test="payment-edit"]').click();
    await expect(page.locator('[data-test="edit-method-fixed"] dd')).toHaveText(['PayPal', P_TXN]);
    await expect(page.locator('[data-test="edit-method-fixed-line"]')).toHaveText(
      'A refund or reversal follows this payment by its PayPal reference, so the method and reference stay.',
    );
    await expect(page.locator('[data-test="manual-method"]')).toHaveCount(0);
    await expect(page.locator('[data-test="manual-reference"]')).toHaveCount(0);
    // Its amount and day stay editable, and the list sits under them.
    await expect(page.locator('[data-test="manual-amount"]')).toHaveCount(1);
    await expect(page.locator('[data-test="edit-rows"] [data-test="edit-row-fact"] dd')).toHaveText([`-€30.00 on 12 Nov 2026 · PayPal ${R_TXN}`]);
    await expect(page.locator('[data-test="edit-rows"] [data-test="edit-kept"] dd')).toHaveText('€90.00 of €120.00');
  });

  test('the read: a failure says so and Try again lists the rows; a 404 says nothing', async ({ page }) => {
    const fake = newFake({ rowsStatus: 500 });
    await open(page, fake);
    await expect(page.locator('[data-test="transactions-rows-unread"]')).toContainText('Your refunds and reversals could not be loaded, so no payment shows what was taken back.');
    await expect(page.locator('[data-test="transactions-rows-retry"]')).toHaveText('Try again');
    await expect(refundRow(page)).toHaveCount(0);
    await openAllMonths(page);
    await expect(paymentRow(page).locator('[data-test="payment-follow-line"]')).toHaveCount(0);

    fake.rowsStatus = 200;
    await page.locator('[data-test="transactions-rows-retry"]').click();
    await expect(page.locator('[data-test="transactions-rows-unread"]')).toHaveCount(0);
    await expect(refundRow(page)).toHaveCount(1);
    await expect(paymentRow(page).locator('[data-test="payment-follow-line"]')).toHaveText('€30.00 refunded on 12 Nov 2026');

    const older = newFake({ rowsStatus: 404 });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mock(page, older);
    await page.reload();
    await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
    await expect.poll(() => older.requests.filter((r) => r.path === '/invoicing/paypal-rows').length).toBeGreaterThan(0);
    await openAllMonths(page);
    await expect(paymentRow(page)).toHaveCount(1);
    await expect(page.locator('[data-test="transactions-rows-unread"]')).toHaveCount(0);
    await expect(refundRow(page)).toHaveCount(0);
    await expect(paymentRow(page).locator('[data-test="payment-follow-line"]')).toHaveCount(0);
  });

  test('the read: while it is pending no payment line is drawn', async ({ page }) => {
    let release!: () => void;
    const fake = newFake({ rowsHeld: new Promise<void>((r) => { release = r; }) });
    await open(page, fake);
    await openAllMonths(page);
    await expect(paymentRow(page)).toHaveCount(1);
    await expect.poll(() => fake.requests.filter((r) => r.path === '/invoicing/paypal-rows').length).toBe(1);
    await expect(paymentRow(page).locator('[data-test="payment-follow-line"]')).toHaveCount(0);
    await expect(page.locator('[data-test="transactions-rows-unread"]')).toHaveCount(0);
    release();
    await expect(paymentRow(page).locator('[data-test="payment-follow-line"]')).toHaveText('€30.00 refunded on 12 Nov 2026');
  });
});

test.describe('#13054 on a phone', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test('ruling 6: the card, its name in three forms, and a tap that opens the payment', async ({ page }) => {
    const h = CASES.find((c) => c.letter === 'H')!;
    const fake = caseFake([h]);
    fake.payments.push(paymentP());
    fake.rows.push(refundR());
    await open(page, fake, 390);
    await openAllMonths(page);
    const name = (txn: string) => refundRow(page, txn).locator('[data-test="card-body"]');
    await expect(name(R_TXN)).toHaveAccessibleName('Edit the payment this refund follows: 3 Oct 2026 · Mara Esempio');
    await expect(name(caseRowTxn('H', 0))).toHaveAccessibleName('Edit the payment this reversal follows: 3 Oct 2026 · Case H');
    await expect(name(caseRowTxn('H', 1))).toHaveAccessibleName('Edit the payment this return follows: 3 Oct 2026 · Case H');
    const card = refundRow(page);
    await expect(card.locator('[data-test="row-category"]')).toHaveText('Follows its payment');
    await expect(card.locator('[data-test="payment-select"]')).toHaveCount(0);
    await card.locator('[data-test="row-what"]').click();
    await expect(page.locator('[data-test="edit-facts"]')).toBeVisible();
    await expect(page.locator('[data-test="edit-kept"] dd')).toHaveText('€90.00 of €120.00');
  });

  test("ruling 7: the payment's card carries its line after the category line", async ({ page }) => {
    await open(page, newFake(), 390);
    await openAllMonths(page);
    const card = paymentRow(page);
    await expect(card.locator('[data-test="payment-follow-line"]')).toHaveText('€30.00 refunded on 12 Nov 2026');
    const lineTop = (await card.locator('[data-test="payment-follow-line"]').boundingBox())!.y;
    const categoryTop = (await card.locator('[data-test="row-category-client"]').boundingBox())!.y;
    expect(lineTop).toBeGreaterThan(categoryTop);
  });
});

// Select all's measured wrap (ruling 6): one reason is one line at 390 and
// two at 360; two reasons are two lines at 390 and 360 and one at 1440.
// Nothing scrolls sideways, and a line breaks only after a "·".
test.describe('#13054 Select all wraps at a "·"', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  const oneReason = () => newFake({ payments: [paymentP({ paid_on: '2026-11-02T00:00:00Z' }), payment(9, '2026-11-25'), payment(10, '2026-11-26')] });
  const twoReasons = () => newFake({
    payments: [paymentP({ paid_on: '2026-11-02T00:00:00Z' }), payment(8, '2026-11-20', { invoice: { id: 4, status: 'issued', invoice_number: '2026-004' }, on_issued_invoice: true }), payment(9, '2026-11-25')],
  });
  for (const [width, one, two] of [[1440, 1, 1], [390, 1, 2], [360, 2, 2]] as const) {
    test(`at ${width}`, async ({ page }) => {
      const label = page.locator('[data-test="select-all-shown"] label');
      await open(page, oneReason(), width);
      await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 3 of 4 shown · 1 follows its payment');
      expect(await linesOf(label)).toBe(one);

      await open(page, twoReasons(), width);
      await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 2 of 4 shown · 1 invoiced · 1 follows its payment');
      expect(await linesOf(label)).toBe(two);
      // A reason never breaks inside itself: its spaces are no-break spaces.
      const text = await label.innerText();
      expect(text).toContain('1 follows its payment');
      expect(text).toContain('1 invoiced');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const dir = process.env.EVIDENCE_DIR;
      if (dir) await page.locator('[data-test="select-all-shown"]').screenshot({ path: `${dir}/select-all-two-reasons-${width}.png` });
    });
  }
});

// The §3.90 captures, with EVIDENCE_DIR set: Transactions with case A, both
// months open, and P's dialog, at 390 and 1440, light and dark. The same
// test run on the branch's base gives the "before" set: it captures before
// it asserts anything this change adds.
test.describe('#13054 captures', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
  test.skip(!process.env.EVIDENCE_DIR, 'captures only with EVIDENCE_DIR');

  for (const width of [1440, 390]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`case A at ${width}, ${theme}`, async ({ page }) => {
        const dir = process.env.EVIDENCE_DIR!;
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        await open(page, newFake(), width);
        await openAllMonths(page);
        await expect(paymentRow(page)).toBeVisible();
        await page.waitForTimeout(300);
        await page.locator('[data-test="payments-panel"]').screenshot({ path: `${dir}/transactions-case-a-${width}-${theme}.png` });
        await paymentRow(page).locator(width < 640 ? '[data-test="card-body"]' : '[data-test="payment-edit"]').click();
        await expect(page.locator('[data-test="edit-facts"]')).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${dir}/dialog-case-a-${width}-${theme}.png` });
      });

      // The one sentence the epic does not give: the rows' read failed.
      test(`the rows unread at ${width}, ${theme}`, async ({ page }) => {
        const dir = process.env.EVIDENCE_DIR!;
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        await open(page, newFake({ rowsStatus: 500 }), width);
        await expect(page.locator('[data-test="transactions-rows-unread"]')).toBeVisible();
        await page.waitForTimeout(300);
        await page.locator('[data-test="payments-panel"]').screenshot({ path: `${dir}/transactions-rows-unread-${width}-${theme}.png` });
      });
    }
  }
});
