import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app, system_3 #12350-B4 (#13056): invoices compare against what
 *  was kept (ruling 10, client half) and name what happened to a covered
 *  payment (ruling 7). A payment a refund or reversal took back in full,
 *  with no live invoice, reads "No invoice needed", has no Generate invoice,
 *  holds Create invoice and Generate invoices with a reason (design ack
 *  c91130), and is left out of its month's Generate. A draft sums Kept. Every
 *  call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered FIRST so nothing reaches the live server.
 *
 *  The epic's cases: A, €120.00 on 2026-10-03 with a €30.00 Refund paid on
 *  2026-11-12 (Kept €90.00); C, €120.00 refunded in full (Kept €0.00). The
 *  names and ids are invented. With EVIDENCE_DIR set, the §3.90 captures are
 *  saved there. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  rows: Json[];
  invoices: Json[];
  /** The status /paypal-rows answers with, 200 unless set. */
  rowsStatus?: number;
  /** What the month's Generate answers with. */
  generate?: Json;
  requests: Array<{ method: string; path: string; body: string }>;
}

const A = 7;
const C = 8;
const X = 9;

const payment = (id: number, over: Json = {}) => ({
  id, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: `9PAY${id}0000000000`, shown_reference: `9PAY${id}0000000000`,
  paid_on: '2026-10-03T00:00:00Z', created_at: '2026-10-04T09:00:00Z', currency: 'EUR', gross_cents: 12000,
  sender_name: `Case ${id}`, sender_email: '', note: 'Portrait', category: 'paid_work', client_id: null,
  invoice: null, on_issued_invoice: false, ...over,
});

let rowSeq = 0;
const refund = (paymentId: number, cents: number, day = '2026-11-12') => ({
  id: ++rowSeq, transaction_id: `4RF${paymentId}${String(rowSeq).padStart(13, '0')}`, reference_txn_id: `9PAY${paymentId}0000000000`,
  kind: 'refund_paid', paid_on: `${day}T00:00:00Z`, created_at: `${day}T10:00:00Z`, currency: 'EUR', amount_cents: cents, fee_cents: 0,
  payment_id: paymentId,
});

const caseA = () => payment(A, { sender_name: 'Mara Esempio' });
const caseC = () => payment(C, { sender_name: 'Lio Esempio' });
const plainX = () => payment(X, { gross_cents: 5000, sender_name: 'Payer Nine', paid_on: '2026-10-20T00:00:00Z' });

function newFake(over: Partial<Fake> = {}): Fake {
  return { payments: [caseA(), caseC(), plainX()], rows: [refund(A, 3000), refund(C, 12000)], invoices: [], requests: [], ...over };
}

const draft = (id: number, paymentIds: number[], over: Json = {}) => ({
  id, status: 'draft', client_id: null, client_name: '', invoice_number: null, number: null, issue_date: null,
  service_date_from: '2026-10-03T00:00:00Z', service_date_to: '2026-10-03T00:00:00Z', vat_rate_bp: 1900, total_cents: 9000,
  currency: 'EUR', payment_ids: paymentIds, payment_count: paymentIds.length, ...over,
});

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

function detailOf(fake: Fake, inv: Json): Json {
  const payments = fake.payments.filter((p) => inv.payment_ids.includes(p.id));
  return {
    invoice: inv,
    line_items: inv.line_items || [{ id: inv.id * 100, position: 1, description: 'Portrait', quantity_milli: 1000, unit_price_cents: inv.total_cents, line_total_cents: inv.total_cents }],
    payments,
    warnings: [],
    client_name: inv.client_name,
    restorable_payment_ids: [],
  };
}

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '' });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: url.searchParams.get('removed') ? [] : fake.payments });
    if (path === '/invoicing/paypal-rows' && method === 'GET') {
      if (fake.rowsStatus && fake.rowsStatus !== 200) return json(route, fake.rowsStatus, { error: { code: 'internal', message: 'down' } });
      return json(route, 200, { rows: fake.rows });
    }
    if (path === '/invoicing/book/selection') {
      return json(route, 200, { selection: { preset: 'work_only', income: ['paid_work'], expense_all: true, expense: [] }, presets: [] });
    }
    if (path === '/invoicing/invoices' && method === 'GET') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: fake.invoices.filter((i) => !status || i.status === status) });
    }
    if (path === '/invoicing/invoices/generate' && method === 'POST') return json(route, 201, fake.generate || { invoices: [], skipped: [] });
    const m = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (m && method === 'GET') {
      const inv = fake.invoices.find((i) => i.id === Number(m[1]));
      return inv ? json(route, 200, detailOf(fake, inv)) : json(route, 404, { error: { code: 'not_found', message: 'Invoice not found' } });
    }
    if (path.startsWith('/invoicing/invoices/') && path.endsWith('/history')) return json(route, 200, { events: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake, width = 1440, height = 900): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-12-14T12:00:00Z'));
  await page.setViewportSize({ width, height });
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

async function openInvoices(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await expect(page.locator('[data-test="invoices-panel"]')).toBeVisible();
}

const paymentRow = (page: Page, id: number) => page.locator(`[data-test="payment-row"][data-txn="9PAY${id}0000000000"]`);
const tick = (page: Page, id: number) => paymentRow(page, id).locator('[data-test="payment-select"] input').check();
const state = (page: Page, id: number) => paymentRow(page, id).locator('[data-test="row-invoice-state"]');
const caption = (page: Page) => page.locator('[data-test="create-invoice-hint"]');
const createButton = (page: Page) => page.locator('[data-test="create-invoice"]');
const generateButton = (page: Page) => page.locator('[data-test="generate-selected"]');

// Opens every month fold that is closed, so the whole list is in view.
async function openAllMonths(page: Page): Promise<void> {
  const groups = page.locator('[data-test="ledger-group"]');
  for (let i = 0; i < (await groups.count()); i += 1) {
    const g = groups.nth(i);
    if (!(await g.evaluate((el) => (el as HTMLDetailsElement).open))) await g.locator('[data-test="ledger-group-summary"]').click();
  }
}

async function shoot(page: Page, name: string): Promise<void> {
  const dir = process.env.EVIDENCE_DIR;
  if (!dir) return;
  const scheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || 'light');
  await page.screenshot({ path: `${dir}/${name}-${page.viewportSize()!.width}-${scheme}.png`, fullPage: true });
}

test.describe('#13056 Transactions: nothing kept', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test('case C reads "No invoice needed", has no Generate invoice, and counts under that filter; case A is still invoiced', async ({ page }) => {
    await open(page, newFake());
    await openAllMonths(page);
    await expect(state(page, C)).toHaveText('No invoice needed');
    await expect(paymentRow(page, C).locator('[data-test="row-generate"]')).toHaveCount(0);
    await expect(state(page, A)).toHaveText('Not invoiced');
    await expect(paymentRow(page, A).locator('[data-test="row-generate"]')).toHaveCount(1);
    await page.locator('[data-test="invoice-filter"]').click();
    await expect(page.getByRole('option', { name: 'Not invoiced (2)', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'No invoice needed (1)', exact: true })).toBeVisible();
    await page.getByRole('option', { name: 'No invoice needed (1)', exact: true }).click();
    await expect(paymentRow(page, C)).toHaveCount(1);
    await expect(paymentRow(page, A)).toHaveCount(0);
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: /^All invoice/ }).click();
    await shoot(page, 'transactions-case-c');
  });

  test('a live invoice still wins over nothing kept: "Draft" and its link', async ({ page }) => {
    await open(page, newFake({ payments: [caseA(), payment(C, { sender_name: 'Lio Esempio', invoice: { id: 31, status: 'draft' } }), plainX()] }));
    await openAllMonths(page);
    await expect(paymentRow(page, C).locator('[data-test="row-invoice"]')).toHaveText('Draft');
    await expect(state(page, C)).toHaveCount(0);
  });

  test('ticked alone: the server\'s own sentence, and Generate invoice is held', async ({ page }) => {
    await open(page, newFake());
    await openAllMonths(page);
    await tick(page, C);
    await expect(caption(page)).toHaveText('This payment was refunded or reversed in full, so there is nothing to invoice.');
    await expect(generateButton(page)).toBeDisabled();
  });

  test('ticked beside case A: both held, with the singular reason; two of three: the plural', async ({ page }) => {
    const fake = newFake();
    fake.payments.push(payment(11, { sender_name: 'Case Eleven', paid_on: '2026-10-10T00:00:00Z' }));
    fake.rows.push(refund(11, 12000));
    await open(page, fake);
    await openAllMonths(page);
    await tick(page, A);
    // One payment alone shows Generate alone (§3.173 Decision 50).
    await expect(generateButton(page)).toBeEnabled();
    await tick(page, C);
    await expect(caption(page)).toHaveText('1 of the 2 selected was refunded or reversed in full, so there is nothing to invoice. Deselect it to create or generate invoices.');
    await expect(createButton(page)).toBeDisabled();
    await expect(generateButton(page)).toBeDisabled();
    await shoot(page, 'transactions-held');
    await tick(page, 11);
    await expect(caption(page)).toHaveText('2 of the 3 selected were refunded or reversed in full, so there is nothing to invoice for them. Deselect them to create or generate invoices.');
    // Deselecting them gives the buttons back.
    await paymentRow(page, C).locator('[data-test="payment-select"] input').uncheck();
    await paymentRow(page, 11).locator('[data-test="payment-select"] input').uncheck();
    await expect(generateButton(page)).toBeEnabled();
    await expect(page.getByText(/refunded or reversed in full/)).toHaveCount(0);
  });

  test('a not-Paid-work payment ticked too: its reason comes first', async ({ page }) => {
    const fake = newFake();
    fake.payments.push(payment(12, { category: 'uncategorised', sender_name: 'Case Twelve' }));
    await open(page, fake);
    await openAllMonths(page);
    await tick(page, C);
    await tick(page, 12);
    await expect(caption(page)).toHaveText(/^1 of the 2 selected is not Paid work/);
  });

  test('rows not read: the page offers what it offered before, and the server stays the rule', async ({ page }) => {
    await open(page, newFake({ rowsStatus: 500 }));
    await openAllMonths(page);
    await expect(state(page, C)).toHaveText('Not invoiced');
    await expect(paymentRow(page, C).locator('[data-test="row-generate"]')).toHaveCount(1);
    await tick(page, A);
    await tick(page, C);
    await expect(createButton(page)).toBeEnabled();
    await expect(generateButton(page)).toBeEnabled();
    await expect(page.getByText(/refunded or reversed in full/)).toHaveCount(0);
  });

  test('no row stored: every payment reads as before', async ({ page }) => {
    await open(page, newFake({ rows: [] }));
    await openAllMonths(page);
    await expect(state(page, C)).toHaveText('Not invoiced');
    await tick(page, A);
    await tick(page, C);
    await expect(createButton(page)).toBeEnabled();
    await expect(generateButton(page)).toBeEnabled();
  });
});

test.describe('#13056 on a phone', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test('at 390: the invoice row is not drawn while case C is ticked, and the reason stands in its place', async ({ page }) => {
    await open(page, newFake(), 390, 844);
    await openAllMonths(page);
    await tick(page, A);
    await expect(page.locator('[data-test="selection-bar"] .bar-invoices')).toHaveCount(1);
    await tick(page, C);
    await expect(page.locator('[data-test="selection-bar"] .bar-invoices')).toHaveCount(0);
    await expect(caption(page)).toHaveText('1 of the 2 selected was refunded or reversed in full. Deselect it to invoice these.');
    await expect(paymentRow(page, C).locator('[data-test="row-invoice-state"]')).toHaveText('No invoice needed');
    await shoot(page, 'transactions-bar');
  });

  test('at 360×740: a two-digit selection with nothing kept keeps the bar and the top bar within 185px', async ({ page }) => {
    // 15 payments in October, 12 refunded in full: "12 of the 15 selected
    // were …" (design ack c91130).
    const payments: Json[] = [];
    const rows: Json[] = [];
    for (let i = 0; i < 15; i += 1) {
      const id = 20 + i;
      payments.push(payment(id, { sender_name: `Case ${id}`, paid_on: `2026-10-${String(i + 1).padStart(2, '0')}T00:00:00Z` }));
      if (i < 12) rows.push(refund(id, 12000));
    }
    await open(page, newFake({ payments, rows }), 360, 740);
    await openAllMonths(page);
    await page.locator('[data-test="select-all-shown"] input[type="checkbox"]').check();
    await expect(caption(page)).toHaveText('12 of the 15 selected were refunded or reversed in full. Deselect them to invoice these.');
    await expect(page.locator('[data-test="selection-bar"] .bar-invoices')).toHaveCount(0);
    const covered = (await page.locator('[data-test="selection-bar"]').boundingBox())!.height + 58;
    console.log(`#13056 360x740 twelve of fifteen nothing kept: bar + 58 = ${Math.round(covered * 10) / 10} (cap 185)`);
    test.info().annotations.push({ type: 'bar-height', description: `360×740 twelve of fifteen nothing kept: bar + 58 = ${Math.round(covered * 10) / 10} (cap 185)` });
    expect(covered).toBeLessThanOrEqual(185);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test.describe('#13056 the month\'s Generate', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test('a month whose only paid work was refunded in full: nothing to invoice, and the month stays in the select', async ({ page }) => {
    await open(page, newFake({ payments: [caseC()], rows: [refund(C, 12000)] }));
    await openInvoices(page);
    await expect(page.locator('[data-test="filter-month"]')).toContainText('October 2026');
    await expect(page.locator('[data-test="generate-scope"]')).toHaveText('Nothing to invoice in October 2026: its 1 paid-work payment was refunded or reversed in full.');
    await expect(page.locator('[data-test="generate-invoices"]')).toBeDisabled();
    await shoot(page, 'invoices-nothing');
  });

  test('two refunded in full: the plural', async ({ page }) => {
    const second = payment(11, { sender_name: 'Case Eleven' });
    await open(page, newFake({ payments: [caseC(), second], rows: [refund(C, 12000), refund(11, 12000)] }));
    await openInvoices(page);
    await expect(page.locator('[data-test="generate-scope"]')).toHaveText('Nothing to invoice in October 2026: its 2 paid-work payments were refunded or reversed in full.');
  });

  test('the rest invoiced: every paid-work payment has an invoice or was refunded or reversed in full', async ({ page }) => {
    const fake = newFake({
      payments: [payment(A, { invoice: { id: 40, status: 'issued', invoice_number: '2026-004' }, on_issued_invoice: true }), caseC()],
      invoices: [draft(40, [A], { status: 'issued', invoice_number: '2026-004', number: 4, issue_date: '2026-10-20T00:00:00Z' })],
    });
    await open(page, fake);
    await openInvoices(page);
    await page.locator('[data-test="filter-month"]').click();
    await page.getByRole('option', { name: 'October 2026', exact: true }).click();
    await expect(page.locator('[data-test="generate-scope"]')).toHaveText('Every paid-work payment in October 2026 has an invoice or was refunded or reversed in full.');
  });

  test('case A beside case C: one payment to draft, and case C is not counted', async ({ page }) => {
    await open(page, newFake({ payments: [caseA(), caseC()] }));
    await openInvoices(page);
    await expect(page.locator('[data-test="generate-scope"]')).toHaveText('1 payment to draft');
  });

  test("rows not read: the press goes to the server, and its left_out is what the page then says", async ({ page }) => {
    const fake = newFake({ payments: [caseC()], rows: [refund(C, 12000)], rowsStatus: 500, generate: { invoices: [], skipped: [], left_out: [{ payment_id: C, reason: 'nothing_kept' }] } });
    await open(page, fake);
    await openInvoices(page);
    await expect(page.locator('[data-test="generate-scope"]')).toHaveText('1 payment to draft');
    await page.locator('[data-test="generate-invoices"]').click();
    await expect(page.locator('[data-test="review-summary"]')).toHaveText('Nothing to invoice in October 2026: its 1 paid-work payment was refunded or reversed in full.');
  });

  test("rows not read, case A invoiced: the server's skipped and left_out give the line for both", async ({ page }) => {
    const fake = newFake({
      payments: [payment(A, { invoice: { id: 40, status: 'issued', invoice_number: '2026-004' }, on_issued_invoice: true }), caseC()],
      invoices: [draft(40, [A], { status: 'issued', invoice_number: '2026-004', number: 4, issue_date: '2026-10-20T00:00:00Z' })],
      rowsStatus: 500,
      generate: { invoices: [], skipped: [{ payment_id: A, invoice: { id: 40, status: 'issued' } }], left_out: [{ payment_id: C, reason: 'nothing_kept' }] },
    });
    await open(page, fake);
    await openInvoices(page);
    await page.locator('[data-test="filter-month"]').click();
    await page.getByRole('option', { name: 'October 2026', exact: true }).click();
    await page.locator('[data-test="generate-invoices"]').click();
    await expect(page.locator('[data-test="review-summary"]')).toHaveText('Every paid-work payment in October 2026 has an invoice or was refunded or reversed in full.');
  });
});

test.describe('#13056 a draft and an invoice name what happened to a payment', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  async function openInvoice(page: Page, fake: Fake): Promise<void> {
    await open(page, fake);
    await openInvoices(page);
    await page.locator('[data-test="filter-month"]').click();
    await page.getByRole('option', { name: 'All months', exact: true }).click();
    await page.locator('[data-test="invoice-row"]').first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
  }

  test("case A alone: the covers line keeps €120.00, ruling 7's line is under it, and the total matches Kept", async ({ page }) => {
    const fake = newFake({ payments: [payment(A, { sender_name: 'Mara Esempio', invoice: { id: 50, status: 'draft' } })], invoices: [draft(50, [A])] });
    await openInvoice(page, fake);
    await expect(page.locator('[data-test="draft-covers-head"]')).toHaveText(/^Covers 1 payment: €120\.00 from Mara Esempio/);
    await expect(page.locator('[data-test="draft-covers-follows"]')).toHaveText('€30.00 refunded on 12 Nov 2026');
    // Priced at Kept (€90.00) by the server: no difference.
    await expect(page.locator('[data-test="draft-difference"]')).toHaveCount(0);
    await shoot(page, 'draft-covers');
  });

  test('case A and a plain payment: the sum and the difference are Kept, each line keeps its amount', async ({ page }) => {
    const fake = newFake({
      payments: [payment(A, { sender_name: 'Mara Esempio', invoice: { id: 51, status: 'draft' } }), payment(X, { gross_cents: 5000, sender_name: 'Payer Nine', invoice: { id: 51, status: 'draft' } })],
      invoices: [draft(51, [A, X], { total_cents: 17000 })],
    });
    await openInvoice(page, fake);
    await expect(page.locator('[data-test="draft-covers-head"]')).toHaveText('Covers 2 payments, €140.00 in all:');
    await expect(page.locator('[data-test="draft-covers-line"]').first()).toContainText('€120.00 from Mara Esempio');
    await expect(page.locator('[data-test="draft-covers-item"]').first().locator('[data-test="draft-covers-follows"]')).toHaveText('€30.00 refunded on 12 Nov 2026');
    await expect(page.locator('[data-test="draft-covers-item"]').nth(1).locator('[data-test="draft-covers-follows"]')).toHaveCount(0);
    await expect(page.locator('[data-test="draft-difference"]')).toHaveText('The total (€170.00) differs from the payments it covers (€140.00).');
  });

  test('case C on a draft made before its refund: it can be opened, and it says why the total differs', async ({ page }) => {
    const fake = newFake({ payments: [payment(C, { sender_name: 'Lio Esempio', invoice: { id: 52, status: 'draft' } })], invoices: [draft(52, [C], { total_cents: 12000 })] });
    await openInvoice(page, fake);
    await expect(page.locator('[data-test="draft-covers-follows"]')).toHaveText('Refunded in full on 12 Nov 2026');
    await expect(page.locator('[data-test="draft-difference"]')).toHaveText('The total (€120.00) differs from the payments it covers (€0.00).');
  });

  test("an issued invoice's Payments covered: the payment's amount, then ruling 7's line", async ({ page }) => {
    const fake = newFake({
      payments: [payment(A, { sender_name: 'Mara Esempio', invoice: { id: 53, status: 'issued', invoice_number: '2026-005' }, on_issued_invoice: true })],
      invoices: [draft(53, [A], { status: 'issued', invoice_number: '2026-005', number: 5, issue_date: '2026-10-05T00:00:00Z', total_cents: 12000 })],
    });
    await openInvoice(page, fake);
    const item = page.locator('[data-test="invoice-payment"]');
    await expect(item).toContainText('€120.00');
    await expect(item.locator('[data-test="invoice-payment-follows"]')).toHaveText('€30.00 refunded on 12 Nov 2026');
  });

  test('no row stored: the covers lines and the sums are as before', async ({ page }) => {
    const fake = newFake({ rows: [], payments: [payment(A, { sender_name: 'Mara Esempio', invoice: { id: 54, status: 'draft' } })], invoices: [draft(54, [A], { total_cents: 12000 })] });
    await openInvoice(page, fake);
    await expect(page.locator('[data-test="draft-covers-follows"]')).toHaveCount(0);
    await expect(page.locator('[data-test="draft-difference"]')).toHaveCount(0);
  });
});
