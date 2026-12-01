import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app (system_3 #12350 ruling 5, after #12259): each refund or
 *  reversal of a payment in the book that a PayPal import stored, or that a
 *  payment or row it stored now answers, is named under the import summary.
 *  The line gives the day the money went back, what the Book counts of the
 *  row, and its issued invoice, with the payment's door while the payment is
 *  live. The summary counts the rows added, and a muted line each counts the
 *  rows that found no payment and those already in the book as an expense.
 *  The import answer's `paypal_rows` comes from an in-memory fake of
 *  aspirant-server's /invoicing/payments/import; a catch-all /api/ → 404 is
 *  registered FIRST. Every name, id and amount is invented. */

type Json = Record<string, any>;

const payment = (id: number, over: Json = {}): Json => ({
  id, kind: 'incoming', entry: 'imported', source: 'paypal', transaction_id: `PPUNDO0000${id}`, method: 'paypal',
  reference: '', paid_on: '2026-10-03T00:00:00Z', currency: 'EUR', gross_cents: 12000, sender_name: 'Mara Esempio',
  sender_email: '', note: '', category: 'paid_work', client_id: null, on_invoice: false, on_issued_invoice: false,
  invoice: null, ...over,
});

// 1: Paid work, counted. 2: Paid work on an issued invoice. 3: Uncategorised,
// which the "Work only" selection does not count.
const PAYMENTS = [
  payment(1),
  payment(2, { paid_on: '2026-09-14T00:00:00Z', gross_cents: 35000, sender_name: 'Galerie Nord', on_invoice: true, on_issued_invoice: true, invoice: { id: 7, status: 'issued', invoice_number: '2026-012' } }),
  payment(3, { paid_on: '2026-10-20T00:00:00Z', gross_cents: 8000, sender_name: 'Luca Beispiel', category: 'uncategorised' }),
];

// One line of the answer's `paypal_rows.lines`, as aspirant-server's
// paypalRowLine sends it (system_3 #13050).
const lineOf = (p: Json, over: Json = {}): Json => ({
  kind: 'reversal', transaction_id: `PPREV0000${p.id}`, paid_on: '2026-11-12', amount_cents: p.gross_cents, currency: p.currency,
  payment: { id: p.id, transaction_id: p.transaction_id, paid_on: p.paid_on.slice(0, 10), sender_name: p.sender_name, gross_cents: p.gross_cents, currency: p.currency },
  book: { state: 'full', counted_cents: p.gross_cents },
  ...over,
});

const WORK_ONLY = { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] };

interface Fake {
  /** The answer's `paypal_rows`; absent, the answer has none. */
  rows?: { lines: Json[]; unmatched?: number; as_expense?: number };
  /** Fields over the fake's own summary. */
  summary?: Json;
  candidates: Json[];
  payments?: Json[];
  requests: Array<{ method: string; path: string; body: string }>;
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '' });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 13 } });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: [] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments || PAYMENTS });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/book/selection' && method === 'GET') return json(route, 200, WORK_ONLY);
    if (path === '/invoicing/expense-categories' && method === 'GET') return json(route, 200, { categories: [{ name: 'other' }] });
    if (path === '/invoicing/payments/import' && method === 'POST') {
      const n = fake.rows ? fake.rows.lines.length : 0;
      const body: Json = {
        summary: { rows_read: n, imported: 0, refunds_or_reversals: n, duplicates: 0, skipped: 0, skipped_reasons: {}, format: 'csv', ...fake.summary },
        expense_candidates: fake.candidates,
      };
      if (fake.rows) body.paypal_rows = { unmatched: 0, as_expense: 0, ...fake.rows };
      return json(route, 200, body);
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

async function importFile(page: Page): Promise<void> {
  await page.locator('[data-test="payments-file"]').setInputFiles([{ name: 'paypal.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n') }]);
  await expect(page.locator('[data-test="import-summary"]')).toBeVisible();
}

const lead = (page: Page) => page.locator('[data-test="paypal-undone-lead"]');
const texts = (page: Page) => page.locator('[data-test="paypal-undone-text"]');
const firstLine = (page: Page) => page.locator('[data-test="import-summary"] .summary__line').first();

const [P1, P2, P3] = PAYMENTS;
const at = (rows: Fake['rows'], over: Partial<Fake> = {}): Fake => ({ rows, candidates: [], requests: [], ...over });

test.describe('#12350 ruling 5: the import summary names each refund or reversal it stored', () => {
  test('the count clause sits after "N set to Refund", singular and plural, and only above 0', async ({ page }) => {
    const fake = at({ lines: [lineOf(P1, { kind: 'refund_paid', amount_cents: 3000, book: { state: 'full', counted_cents: 3000 } })] }, {
      summary: { rows_read: 4, imported: 2, refunds: 1, refunds_or_reversals: 1, skipped: 1 },
    });
    await open(page, fake);
    await importFile(page);
    await expect(firstLine(page)).toContainText('PayPal CSV: read 4 rows: 2 imported, 1 set to Refund, 1 refund or reversal of a payment added, 0 already imported, 1 skipped.');

    fake.summary = { rows_read: 5, imported: 3, refunds_or_reversals: 2 };
    await importFile(page);
    await expect(firstLine(page)).toContainText('PayPal CSV: read 5 rows: 3 imported, 2 refunds or reversals of payments added, 0 already imported, 0 skipped.');

    fake.summary = { rows_read: 2, imported: 2, refunds_or_reversals: 0 };
    fake.rows = { lines: [] };
    await importFile(page);
    await expect(firstLine(page)).toContainText('PayPal CSV: read 2 rows: 2 imported, 0 already imported, 0 skipped.');
    await expect(page.locator('[data-test="paypal-summary-rows"]')).toHaveCount(0);
    await expect(page.locator('[data-test="paypal-undone"]')).toHaveCount(0);
  });

  test('the first sentence: less than, exactly, more than the payment, and a Reversal returned', async ({ page }) => {
    await open(page, at({ lines: [
      lineOf(P1, { kind: 'refund_paid', transaction_id: 'R1', amount_cents: 3000, book: { state: 'full', counted_cents: 3000 } }),
      lineOf(P1, { kind: 'reversal', transaction_id: 'V1', amount_cents: 12000, paid_on: '2026-11-20', book: { state: 'part', counted_cents: 9000 } }),
      lineOf(P1, { kind: 'refund_paid', transaction_id: 'R2', amount_cents: 15000, paid_on: '2026-11-21', book: { state: 'none', counted_cents: 0 } }),
      lineOf(P1, { kind: 'reversal_returned', transaction_id: 'W1', amount_cents: 12000, paid_on: '2026-12-05', book: { state: 'part', counted_cents: 9000 } }),
    ] }));
    await importFile(page);
    await expect(texts(page)).toHaveText([
      '€30.00 of €120.00 from Mara Esempio, 3 Oct 2026, was refunded on 12 Nov 2026. The Book counts it on that day.',
      '€120.00 from Mara Esempio, 3 Oct 2026, was reversed in full on 20 Nov 2026. The Book counts €90.00 of it: the rest is more than the payment brought in. Check it in PayPal.',
      '€150.00 was refunded on 21 Nov 2026 for the payment of €120.00 from Mara Esempio, 3 Oct 2026. The Book counts none of it: the payment was already taken back in full. Check it in PayPal.',
      '€120.00 was returned to you on 5 Dec 2026 after a reversal of the payment of €120.00 from Mara Esempio, 3 Oct 2026. The Book counts €90.00 of it: no more than that was reversed in your book.',
    ]);
    // Four lines, one payment.
    await expect(lead(page)).toHaveText('1 payment in your book was refunded or reversed:');
  });

  test('the second sentence, in each of its nine states', async ({ page }) => {
    const ret = (book: Json) => lineOf(P1, { kind: 'reversal_returned', amount_cents: 5000, paid_on: '2026-12-05', book });
    const states: Array<[Json, string]> = [
      [lineOf(P1, { payment: { ...lineOf(P1).payment, removed: true }, book: { state: 'payment_removed' } }), 'Its payment is removed, so neither is in the Book.'],
      [lineOf(P3, { book: { state: 'payment_not_counted' } }), 'It is not in the Book until its payment is.'],
      [lineOf(P1), 'The Book counts it on that day.'],
      [lineOf(P1, { kind: 'refund_paid', book: { state: 'part', counted_cents: 9000 } }), 'The Book counts €90.00 of it: the rest is more than the payment brought in. Check it in PayPal.'],
      [lineOf(P1, { book: { state: 'none', counted_cents: 0 } }), 'The Book counts none of it: the payment was already taken back in full. Check it in PayPal.'],
      [ret({ state: 'part', counted_cents: 3000, over_before: true }), 'The Book counts €30.00 of it: the refunds and reversals before it came to more than the payment.'],
      [ret({ state: 'part', counted_cents: 3000 }), 'The Book counts €30.00 of it: no more than that was reversed in your book.'],
      [ret({ state: 'none', counted_cents: 0, over_before: true }), 'The Book counts none of it: the refunds and reversals before it came to more than the payment.'],
      [ret({ state: 'none', counted_cents: 0 }), 'The Book counts none of it: no reversal of this payment is left to return in your book.'],
    ];
    await open(page, at({ lines: states.map(([l], i) => ({ ...l, transaction_id: `S${i}` })) }));
    await importFile(page);
    await expect(texts(page)).toHaveCount(states.length);
    const got = await texts(page).allTextContents();
    expect(got).toHaveLength(states.length);
    states.forEach(([, second], i) => expect(got[i].endsWith(` ${second}`), `${got[i]} / ${second}`).toBe(true));
  });

  test('the lead-in counts payments; when every line is a Reversal returned it says so', async ({ page }) => {
    const returned = (p: Json, id: string) => lineOf(p, { kind: 'reversal_returned', transaction_id: id, paid_on: '2026-12-05', book: { state: 'full', counted_cents: p.gross_cents } });
    const fake = at({ lines: [lineOf(P1), lineOf(P3, { book: { state: 'payment_not_counted' } })] });
    await open(page, fake);
    await importFile(page);
    await expect(lead(page)).toHaveText('2 payments in your book were refunded or reversed:');

    fake.rows = { lines: [returned(P1, 'W1')] };
    await importFile(page);
    await expect(lead(page)).toHaveText('1 payment in your book had a reversal returned:');

    fake.rows = { lines: [returned(P1, 'W1'), returned(P3, 'W3')] };
    await importFile(page);
    await expect(lead(page)).toHaveText('2 payments in your book had reversals returned:');

    // A return beside a reversal is the general lead-in.
    fake.rows = { lines: [lineOf(P1), returned(P1, 'W1')] };
    await importFile(page);
    await expect(lead(page)).toHaveText('1 payment in your book was refunded or reversed:');
  });

  test('a live payment\'s door opens it; a removed payment\'s line has no door', async ({ page }) => {
    const fake = at({ lines: [
      lineOf(P1),
      lineOf(P3, { payment: { ...lineOf(P3).payment, removed: true }, book: { state: 'payment_removed' } }),
    ] });
    await open(page, fake);
    await importFile(page);
    await expect(page.locator('[data-test="paypal-undone-line"][data-payment="3"] [data-test="paypal-undone-open"]')).toHaveCount(0);
    const door = page.getByRole('button', { name: 'Open the payment of €120.00 from Mara Esempio on 3 Oct 2026' });
    await expect(door).toHaveText('Open');
    await door.click();
    await expect(page.locator('[data-test="manual-form"]')).toBeVisible();
    // The summary only reports: nothing but the import was posted.
    expect(fake.requests.filter((r) => r.method !== 'GET').map((r) => r.path)).toEqual(['/invoicing/payments/import']);
  });

  test('an issued invoice adds its sentence, and its door opens the read-only payment', async ({ page }) => {
    await open(page, at({ lines: [lineOf(P2, { kind: 'refund_paid', invoice: { id: 7, invoice_number: '2026-012' } }), lineOf(P1)] }));
    await importFile(page);
    await expect(texts(page)).toHaveText([
      '€350.00 from Galerie Nord, 14 Sep 2026, was refunded in full on 12 Nov 2026. The Book counts it on that day. It is on invoice 2026-012.',
      '€120.00 from Mara Esempio, 3 Oct 2026, was reversed in full on 12 Nov 2026. The Book counts it on that day.',
    ]);
    await page.locator('[data-test="paypal-undone-line"][data-payment="2"] [data-test="paypal-undone-open"]').click();
    await expect(page.locator('[data-test="edit-issued-line"]')).toBeVisible();
  });

  test('the two muted lines, singular and plural, with or without lines above them', async ({ page }) => {
    const unmatched = page.locator('[data-test="paypal-rows-unmatched"]');
    const asExpense = page.locator('[data-test="paypal-rows-as-expense"]');
    const fake = at({ lines: [], unmatched: 1, as_expense: 1 }, { summary: { rows_read: 2, refunds_or_reversals: 1, duplicates: 1 } });
    await open(page, fake);
    await importFile(page);
    await expect(lead(page)).toHaveCount(0);
    await expect(unmatched).toHaveText('1 refund or reversal could not be matched to a payment in your book. It is stored, and counts only once that payment is in your book.');
    await expect(asExpense).toHaveText('1 refund or reversal is already in your book as an expense, so it does not follow its payment. To change that, delete the expense for good (remove it first if it is still on Transactions) and import this file again.');
    await expect(unmatched).toHaveClass(/muted/);
    await expect(asExpense).toHaveClass(/muted/);

    fake.rows = { lines: [lineOf(P1)], unmatched: 2, as_expense: 2 };
    await importFile(page);
    await expect(texts(page)).toHaveCount(1);
    await expect(unmatched).toHaveText('2 refunds or reversals could not be matched to payments in your book. They are stored, and count only once those payments are in your book.');
    await expect(asExpense).toHaveText('2 refunds or reversals are already in your book as expenses, so they do not follow their payments. To change that, delete the expenses for good (remove them first if they are still on Transactions) and import this file again.');
  });

  test('sequence 1: a refund stored earlier is named when its payment arrives', async ({ page }) => {
    await open(page, at({ lines: [lineOf(P1, { kind: 'refund_paid', transaction_id: 'PPREF00001', amount_cents: 3000, book: { state: 'full', counted_cents: 3000 } })] }, {
      summary: { rows_read: 1, imported: 1, refunds_or_reversals: 0 },
    }));
    await importFile(page);
    await expect(firstLine(page)).toContainText('PayPal CSV: read 1 rows: 1 imported, 0 already imported, 0 skipped.');
    await expect(lead(page)).toHaveText('1 payment in your book was refunded or reversed:');
    await expect(texts(page)).toHaveText(['€30.00 of €120.00 from Mara Esempio, 3 Oct 2026, was refunded on 12 Nov 2026. The Book counts it on that day.']);
  });

  test('every expense candidate is offered: a refund is never among them', async ({ page }) => {
    const purchase = { transaction_id: 'PPOUT00001', paid_on: '2026-10-06', currency: 'EUR', amount_cents: 1599, payee_name: 'Papeterie Rossi', note: 'Paper', already_imported: false };
    await open(page, at({ lines: [lineOf(P1)] }, { candidates: [purchase] }));
    await importFile(page);
    const review = page.locator('[data-test="paypal-expenses-review"]');
    await expect(review).toBeVisible();
    await expect(review.locator('[data-test="expense-row"]')).toHaveCount(1);
    await expect(review.locator('[data-test="expense-row"]')).toHaveAttribute('data-txn', 'PPOUT00001');
  });

  test('an answer without paypal_rows, as from a server before it, shows no lines', async ({ page }) => {
    await open(page, at(undefined, { summary: { rows_read: 0 } }));
    await importFile(page);
    await expect(page.locator('[data-test="paypal-undone"]')).toHaveCount(0);
  });

  test('the payer name renders as text, never as markup', async ({ page }) => {
    const p = payment(1, { sender_name: '<b data-test="injected">Mara</b>' });
    await open(page, at({ lines: [lineOf(p)] }, { payments: [p] }));
    await importFile(page);
    await expect(texts(page).first()).toContainText('from <b data-test="injected">Mara</b>, 3 Oct 2026,');
    await expect(page.locator('[data-test="injected"]')).toHaveCount(0);
  });

  test('at 360 the longest lines wrap with no sideways scroll, the door on screen', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await open(page, at({ lines: [
      lineOf(P2, { kind: 'reversal_returned', amount_cents: 35000, paid_on: '2026-12-05', invoice: { id: 7, invoice_number: '2026-012' }, book: { state: 'none', counted_cents: 0, over_before: true } }),
    ], unmatched: 2, as_expense: 2 }));
    await importFile(page);
    await expect(texts(page)).toHaveText(/It is on invoice 2026-012\.$/);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    for (const sel of ['[data-test="paypal-undone-open"]', '[data-test="paypal-undone-text"]', '[data-test="paypal-rows-as-expense"]', '[data-test="paypal-rows-unmatched"]']) {
      const box = (await page.locator(sel).boundingBox())!;
      expect(box.x + box.width, sel).toBeLessThanOrEqual(360);
    }
  });
});
