import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { pastDeaf, pressTwice } from './helpers/armedPress';
import { candidateMonths, invoiceCandidates, openingMonth, uninvoicedCandidates } from '../../src/components/invoicing/listGroups.js';
import { expectRefusalReads } from './helpers/refusalInk';

// Below 640px Status and the issue dates sit behind "More filters" (system_3
// #12279 ruling 1); open it where it is drawn.
async function openMoreFilters(page: Page): Promise<void> {
  await page.locator('[data-test="more-filters"]').waitFor({ state: 'attached' });
  const door = page.locator('[data-test="more-filters-summary"]');
  if (await door.isVisible() && !(await page.locator('details.more-filters').evaluate((d) => (d as HTMLDetailsElement).open))) await door.click();
}

/** The month view on Invoices and the one-at-a-time review (system_3 #11505,
 *  epic #11497 items 1 and 2d; design_conventions §3.159 Decisions 4 and 5).
 *  A month picker leads the toolbar, "Generate invoices for {month}" drafts
 *  one invoice per paid-work payment that has none (aspirant-server #11504),
 *  and the editor walks the drafts as "Invoice x / y" with Reject, Later and
 *  Accept. Every call is answered by a stateful in-memory fake; a catch-all
 *  /api/ → 404 is registered first, so nothing reaches a server. */

type Json = Record<string, any>;

const payment = (id: number, paidOn: string, over: Json = {}) => ({
  id, kind: 'incoming', entry: 'manual', source: 'manual', transaction_id: `M-${id}`, method: 'bank_transfer',
  reference: '', paid_on: `${paidOn}T00:00:00Z`, currency: 'EUR', gross_cents: 10000 * id, sender_name: 'Galerie Nord',
  sender_email: '', note: `Work ${id}`, category: 'paid_work', client_id: 1, on_invoice: false, on_issued_invoice: false,
  invoice: null, ...over,
});

test.describe('#11505 listGroups: what a month\'s generation looks at', () => {
  const rows = [
    payment(1, '2026-10-03'),
    payment(2, '2026-10-12', { invoice: { id: 7, status: 'draft', invoice_number: null } }),
    payment(3, '2026-10-28', { category: 'gift' }),
    payment(4, '2026-10-30', { kind: 'withdrawal' }),
    payment(5, '2026-10-31', { source: 'n26', sender_name: 'PayPal Europe S.a.r.l.' }),
    payment(6, '2026-09-05', { invoice: { id: 1, status: 'issued', invoice_number: '2026-001' } }),
  ];

  test('money in, paid work, paid that month, never a PayPal transfer into N26', () => {
    expect(invoiceCandidates(rows, '2026-10').map((p: Json) => p.id)).toEqual([1, 2]);
    expect(uninvoicedCandidates(rows, '2026-10').map((p: Json) => p.id)).toEqual([1]);
    expect(invoiceCandidates(rows, '2026-09').map((p: Json) => p.id)).toEqual([6]);
    expect(uninvoicedCandidates(rows, '2026-09')).toEqual([]);
    expect(invoiceCandidates(rows, '2026-08')).toEqual([]);
    expect(invoiceCandidates(undefined, '2026-10')).toEqual([]);
  });

  test('the months that have a candidate, newest first', () => {
    expect(candidateMonths(rows)).toEqual(['2026-10', '2026-09']);
    expect(candidateMonths([])).toEqual([]);
  });

  // system_3 #12278 ruling 7, review points 2-3.
  test('the opening month: a draft waits in its work month, never a month after this one', () => {
    const draft = (id: number, from: string | null) => ({ id, status: 'draft', issue_date: null, service_date_from: from && `${from}T00:00:00Z` });
    const onDraft = [payment(1, '2026-10-03', { invoice: { id: 7, status: 'draft', invoice_number: null } })];
    // The payment was paid in October; its draft's work is September's.
    expect(openingMonth(onDraft, [draft(7, '2026-09-28')], '2026-11')).toBe('2026-09');
    // The list could not be read: the draft is read off its payment, as before.
    expect(openingMonth(onDraft, null, '2026-11')).toBe('2026-10');
    // A draft dated ahead is not the month the tab opens on.
    expect(openingMonth([], [draft(8, '2026-12-05'), draft(9, '2026-08-01')], '2026-11')).toBe('2026-08');
    expect(openingMonth([], [draft(8, '2026-12-05')], '2026-11')).toBe('');
    // A draft with no work date has no month; an issued invoice waits for nothing.
    expect(openingMonth([], [draft(10, null), { ...draft(11, '2026-10-01'), status: 'issued' }], '2026-11')).toBe('');
    // Paid work with no invoice waits in its paid month.
    expect(openingMonth(rows, [], '2026-11')).toBe('2026-10');
  });
});

interface Fake {
  payments: Json[];
  invoices: Json[];
  next: number;
  nextId: number;
  // Invoice ids whose issue the server refuses, with its sentence.
  refuseIssue: Record<number, string>;
  requests: Array<{ method: string; path: string; body: string }>;
  // A write held open until released, so a test can act while it runs
  // (system_3 #11670).
  hold?: boolean;
  release?: () => void;
  // Every unfiltered read of the invoice list answered 500 (#12278).
  failUnfiltered?: boolean;
  // A server from before #12318's payment_count leaves the field out.
  noPaymentCount?: boolean;
  // The invoice list's GETs held until released (#12278 review point 2).
  holdList?: Promise<void>;
  // system_3 #12320: one read held until released: an invoice's detail by
  // id, the list by its search text, a stored PDF by id. The PDF is served
  // only when asked for, so the other tests keep no preview.
  holdDetail?: Record<number, Promise<void>>;
  holdSearch?: Record<string, Promise<void>>;
  holdPdf?: Record<number, Promise<void>>;
  servePdf?: boolean;
}

const issuedSeptember = () => ({
  id: 1, status: 'issued', client_id: 1, client_name: 'Galerie Nord', invoice_number: '2026-001', number: 1,
  issue_date: '2026-09-20T00:00:00Z', service_date_from: '2026-09-05T00:00:00Z', service_date_to: '2026-09-05T00:00:00Z',
  vat_rate_bp: 1900, total_cents: 40000, currency: 'EUR', payment_ids: [4],
});

function newFake(): Fake {
  return {
    payments: [
      payment(1, '2026-10-03'),
      payment(2, '2026-10-12'),
      payment(3, '2026-10-28'),
      payment(4, '2026-09-05', { on_invoice: true, on_issued_invoice: true, invoice: { id: 1, status: 'issued', invoice_number: '2026-001' } }),
      payment(5, '2026-10-20', { category: 'gift' }),
      payment(6, '2026-10-21', { category: 'other', client_id: null, sender_name: 'Unbekannt' }),
    ],
    invoices: [issuedSeptember()],
    next: 2,
    nextId: 10,
    refuseIssue: {},
    requests: [],
  };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

function detailOf(fake: Fake, inv: Json): Json {
  const payments = fake.payments.filter((p) => inv.payment_ids.includes(p.id));
  return {
    invoice: inv,
    line_items: inv.line_items || payments.map((p, i) => ({ id: inv.id * 100 + i, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents })),
    payments,
    warnings: [],
    client_name: inv.client_name,
  };
}

/** The server's side of #11504, for a month or for named payments: one draft
 *  per candidate that no live invoice covers, in paid-on order; the others
 *  come back as skipped. */
function generate(fake: Fake, body: { month?: string; payment_ids?: number[] }): Json {
  const out: Json = { invoices: [], skipped: [] };
  const wanted = body.payment_ids ? new Set(body.payment_ids) : null;
  for (const p of [...fake.payments].sort((a, b) => (a.paid_on < b.paid_on ? -1 : a.paid_on > b.paid_on ? 1 : a.id - b.id))) {
    if (wanted ? !wanted.has(p.id) : p.kind !== 'incoming' || p.category !== 'paid_work' || !p.paid_on.startsWith(body.month!)) continue;
    if (p.invoice) {
      out.skipped.push({ payment_id: p.id, reason: 'already_on_invoice', invoice: p.invoice });
      continue;
    }
    const inv = {
      id: fake.nextId++, status: 'draft', client_id: p.client_id, client_name: 'Galerie Nord', invoice_number: null, number: null,
      issue_date: null, service_date_from: p.paid_on, service_date_to: p.paid_on, vat_rate_bp: 1900, total_cents: p.gross_cents,
      currency: 'EUR', payment_ids: [p.id],
    };
    fake.invoices.push(inv);
    p.invoice = { id: inv.id, status: 'draft', invoice_number: null };
    p.on_invoice = true;
    out.invoices.push(detailOf(fake, inv));
  }
  return out;
}

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    if (method !== 'GET') fake.requests.push({ method, path, body: req.postData() || '' });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: fake.next } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin', email: '', paypal_email: '' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [] });
    if (path === '/invoicing/invoices' && method === 'GET') {
      if (fake.holdList) await fake.holdList;
      const searchHold = fake.holdSearch?.[url.searchParams.get('q') || ''];
      if (searchHold) await searchHold;
      if (fake.failUnfiltered && !url.search) return json(route, 500, { error: { code: 'internal', message: 'down' } });
      const status = url.searchParams.get('status');
      const q = (url.searchParams.get('q') || '').toLowerCase();
      // Each row carries how many payments it covers, as the server's list
      // does (system_3 #12318 review point 5).
      return json(route, 200, { invoices: fake.invoices.filter((i) => (!status || i.status === status) && (!q || String(i.client_name).toLowerCase().includes(q))).map((i) => (fake.noPaymentCount ? { ...i } : { ...i, payment_count: i.payment_ids.length })) });
    }
    if (path === '/invoicing/invoices/generate' && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      const out = generate(fake, body);
      return json(route, out.invoices.length ? 201 : 200, out);
    }
    const pdf = path.match(/^\/invoicing\/invoices\/(\d+)\/pdf$/);
    if (pdf && method === 'GET' && fake.servePdf) {
      const hold = fake.holdPdf?.[Number(pdf[1])];
      if (hold) await hold;
      return route.fulfill({ status: 200, contentType: 'application/pdf', body: `%PDF-1.4 invoice ${pdf[1]}` });
    }
    const m = path.match(/^\/invoicing\/invoices\/(\d+)(\/issue|\/cancel)?$/);
    if (m) {
      const inv = fake.invoices.find((i) => i.id === Number(m[1]));
      if (!inv) return json(route, 404, { error: { code: 'not_found', message: 'Invoice not found' } });
      const detailHold = method === 'GET' && !m[2] ? fake.holdDetail?.[inv.id] : undefined;
      if (detailHold) await detailHold;
      if (method !== 'GET' && fake.hold) await new Promise<void>((r) => (fake.release = r));
      if (m[2] === '/cancel' && method === 'POST') {
        Object.assign(inv, { status: 'cancelled', cancel_reason: JSON.parse(req.postData() || '{}').reason, cancelled_at: '2026-11-16T10:00:00Z' });
        return json(route, 200, detailOf(fake, inv));
      }
      if (m[2] && method === 'POST') {
        // The server's own shape since system_3 #12274: a code, its
        // sentence (never shown) and the figures the dialog words.
        if (fake.refuseIssue[inv.id]) {
          return json(route, 422, { error: { code: 'client_address_required', message: fake.refuseIssue[inv.id], details: { total_cents: 30000, limit_cents: 25000, currency: 'EUR' } } });
        }
        const number = fake.next++;
        Object.assign(inv, { status: 'issued', number, invoice_number: `2026-${String(number).padStart(3, '0')}`, issue_date: '2026-11-16T00:00:00Z' });
        for (const p of fake.payments) if (inv.payment_ids.includes(p.id)) p.invoice = { id: inv.id, status: 'issued', invoice_number: inv.invoice_number };
        return json(route, 200, detailOf(fake, inv));
      }
      if (method === 'PUT') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.line_items) {
          inv.line_items = body.line_items.map((l: Json, i: number) => ({ id: inv.id * 100 + i, position: i + 1, ...l, line_total_cents: Math.round((l.quantity_milli * l.unit_price_cents) / 1000) }));
          inv.total_cents = inv.line_items.reduce((n: number, l: Json) => n + l.line_total_cents, 0);
        }
        return json(route, 200, detailOf(fake, inv));
      }
      if (method === 'DELETE') {
        fake.invoices = fake.invoices.filter((i) => i.id !== inv.id);
        for (const p of fake.payments) if (inv.payment_ids.includes(p.id)) Object.assign(p, { invoice: null, on_invoice: false });
        return route.fulfill({ status: 204, body: '' });
      }
      return json(route, 200, detailOf(fake, inv));
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await expect(page.locator('[data-test="invoices-panel"]')).toBeVisible();
}

const monthPicker = (page: Page) => page.getByRole('combobox', { name: 'Work done in' });
const generateButton = (page: Page) => page.locator('[data-test="generate-invoices"]');
const scope = (page: Page) => page.locator('[data-test="generate-scope"]');
const editor = (page: Page) => page.locator('[data-test="invoice-editor"]');
const dialog = (page: Page) => page.getByRole('dialog');
const summary = (page: Page) => page.locator('[data-test="review-summary"]');
// The description is a combobox: it suggests zir saved line categories.
const description = (page: Page) => page.getByRole('combobox', { name: 'Description, line 1' });
const writes = (fake: Fake) => fake.requests.map((r) => `${r.method} ${r.path.replace('/invoicing', '')}`);

async function chooseMonth(page: Page, label: string) {
  await monthPicker(page).click();
  await page.getByRole('option', { name: label, exact: true }).click();
  await expect(monthPicker(page)).toContainText(label);
}

test.describe('#11505 the month view on Invoices', () => {
  test('opens on the newest month with paid work still to invoice, and says how many', async ({ page }) => {
    await open(page, newFake());
    await expect(monthPicker(page)).toContainText('October 2026');
    await expect(generateButton(page)).toHaveText('Generate invoices for October 2026');
    await expect(generateButton(page)).toBeEnabled();
    // Three paid-work payments in October; the gift is not one of them.
    await expect(scope(page)).toHaveText('3 payments to draft');
    // Nothing invoiced for October yet, and the empty state names the month.
    await expect(page.locator('[data-test="invoices-month-empty"]')).toContainText('No invoices for work done in October 2026 yet.');
    await expect(page.locator('[data-test="invoice-row"]')).toHaveCount(0);

    await monthPicker(page).click();
    await expect(page.getByRole('option')).toHaveText(['All months', 'October 2026', 'September 2026']);
  });

  test('a month shows the invoices whose work was done in it; All months is the whole list, with no Generate', async ({ page }) => {
    await open(page, newFake());
    // September's payment is on an issued invoice: nothing to generate, said why.
    await chooseMonth(page, 'September 2026');
    await expect(page.locator('[data-test="invoice-row"]')).toHaveCount(1);
    await expect(page.locator('[data-test="invoice-row"]')).toContainText('2026-001');
    await expect(generateButton(page)).toBeDisabled();
    await expect(scope(page)).toHaveText('Every paid-work payment in September 2026 has an invoice.');

    // All months: the button keeps its place, disabled, and says what it needs.
    await chooseMonth(page, 'All months');
    await expect(page.locator('[data-test="invoice-row"]')).toHaveCount(1);
    await expect(generateButton(page)).toHaveText('Generate invoices');
    await expect(generateButton(page)).toBeDisabled();
    await expect(scope(page)).toHaveText('Choose a month to generate its invoices.');
  });

  test('an invoice with no work date is filed under its issue month; a month with no paid work says so', async ({ page }) => {
    const fake = newFake();
    fake.invoices.push({ ...issuedSeptember(), id: 2, invoice_number: '2026-000', service_date_from: null, service_date_to: null, issue_date: '2026-08-14T00:00:00Z', payment_ids: [] });
    await open(page, fake);
    await monthPicker(page).click();
    await expect(page.getByRole('option')).toHaveText(['All months', 'October 2026', 'September 2026', 'August 2026']);
    await page.getByRole('option', { name: 'August 2026', exact: true }).click();
    await expect(page.locator('[data-test="invoice-row"]')).toHaveCount(1);
    await expect(page.locator('[data-test="invoice-row"]')).toContainText('2026-000');
    await expect(generateButton(page)).toBeDisabled();
    await expect(scope(page)).toHaveText('No paid-work payments in August 2026.');
  });

  test('a draft waiting is work still to do: the tab opens on its month and the button reviews it', async ({ page }) => {
    const fake = newFake();
    // October is fully issued or drafted: one draft waits, nothing is left to draft.
    fake.payments = fake.payments.filter((p) => p.id === 1 || p.id === 4);
    fake.invoices.push({ id: 7, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
      service_date_from: '2026-10-03T00:00:00Z', service_date_to: '2026-10-03T00:00:00Z', vat_rate_bp: 1900, total_cents: 10000, currency: 'EUR', payment_ids: [1] });
    fake.payments[0].invoice = { id: 7, status: 'draft', invoice_number: null };
    await open(page, fake);
    await expect(monthPicker(page)).toContainText('October 2026');
    await expect(generateButton(page)).toHaveText('Review 1 draft for October 2026');
    await expect(scope(page)).toHaveText('1 draft waiting');
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 1');
    // Nothing new was drafted: the one draft is the one from before.
    expect(fake.invoices.filter((i) => i.status === 'draft').map((i) => i.id)).toEqual([7]);
  });

  test('with nothing waiting it opens on All months, as before', async ({ page }) => {
    const fake = newFake();
    fake.payments = fake.payments.filter((p) => p.id === 4);
    await open(page, fake);
    await expect(monthPicker(page)).toContainText('All months');
    await expect(generateButton(page)).toBeDisabled();
    await expect(page.locator('[data-test="invoice-row"]')).toHaveCount(1);
  });
});

/** system_3 #12278: every month label says which month it is, and nothing
 *  waiting is hidden without a word. */
const draftInvoice = (id: number, from: string | null, over: Json = {}) => ({
  id, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
  service_date_from: from && `${from}T00:00:00Z`, service_date_to: from && `${from}T00:00:00Z`, vat_rate_bp: 1900, total_cents: 10000,
  currency: 'EUR', payment_ids: [], ...over,
});
const elsewhere = (page: Page) => page.locator('[data-test="drafts-elsewhere"]');
const rowsShown = (page: Page) => page.locator('[data-test="invoice-row"]:visible');

test.describe('#12278 the month says which month, and nothing waiting is hidden', () => {
  test('drafts in other months get one line under the toolbar, and its button shows every month', async ({ page }) => {
    const fake = newFake();
    // October still has paid work to draft. Two drafts wait in August, one
    // with no work date at all, and one in October itself.
    fake.invoices.push(draftInvoice(20, '2026-08-04'), draftInvoice(21, '2026-08-19'), draftInvoice(22, null), draftInvoice(23, '2026-10-05'));
    await open(page, fake);
    await expect(monthPicker(page)).toContainText('October 2026');
    await expect(elsewhere(page)).toHaveText('3 drafts are waiting in other months. Show all months');
    // Under the toolbar, above the list.
    const order = await page.evaluate(() => ['.toolbar', '[data-test="drafts-elsewhere"]', '[data-test="invoice-group"]']
      .map((sel) => document.querySelector(sel)!.getBoundingClientRect().top));
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    await expect(rowsShown(page)).toHaveCount(1);
    await elsewhere(page).getByRole('button', { name: 'Show all months' }).click();
    await expect(monthPicker(page)).toContainText('All months');
    await expect(elsewhere(page)).toHaveCount(0);
    await expect(page.locator('[data-test="invoice-group"][data-group="drafts"] [data-test="invoice-group-summary"]')).toHaveText('Drafts · 4');

    // One draft elsewhere is one, in the singular.
    await chooseMonth(page, 'August 2026');
    await expect(elsewhere(page)).toHaveText('2 drafts are waiting in other months. Show all months');
    fake.invoices = fake.invoices.filter((i) => ![20, 22].includes(i.id));
    await chooseMonth(page, 'All months');
    await page.reload();
    await page.getByRole('tab', { name: 'Invoices' }).click();
    await expect(monthPicker(page)).toContainText('October 2026');
    await expect(elsewhere(page)).toHaveText('1 draft is waiting in other months. Show all months');
  });

  test('with every draft in the chosen month, or the list unread, there is no line', async ({ page }) => {
    const fake = newFake();
    fake.invoices.push(draftInvoice(23, '2026-10-05'));
    await open(page, fake);
    await expect(monthPicker(page)).toContainText('October 2026');
    await expect(rowsShown(page)).toHaveCount(1);
    await expect(elsewhere(page)).toHaveCount(0);
  });

  test('when the count cannot be read the line is not drawn, never "0 drafts"', async ({ page }) => {
    const fake = newFake();
    fake.invoices.push(draftInvoice(20, '2026-08-04'));
    // The whole list cannot be read, so neither can the count; the month
    // comes from the payments, as before.
    fake.failUnfiltered = true;
    await open(page, fake);
    await expect(monthPicker(page)).toContainText('October 2026');
    await expect(page.locator('[data-test="invoices-error"]')).toBeVisible();
    await expectRefusalReads(page.locator('[data-test="invoices-error"]'), 'InvoicesPanel: the page');  // system_3 #12299
    // A search reads the list again; the count stays unread, so no line.
    await page.getByLabel('Search by client name').fill('galerie');
    await expect(page.locator('[data-test="invoices-filtered-elsewhere"]')).toBeVisible();
    await expect(elsewhere(page)).toHaveCount(0);
  });

  test('a month head says Issued; Drafts stays', async ({ page }) => {
    const fake = newFake();
    fake.invoices.push(draftInvoice(20, '2026-08-04'));
    await open(page, fake);
    await chooseMonth(page, 'All months');
    await expect(page.locator('[data-test="invoice-group-summary"]')).toHaveText(['Drafts · 1', 'Issued September 2026 · 1 invoice']);
  });

  test('a search with nothing in the month says how many the other months hold, and the way to them', async ({ page }) => {
    await open(page, newFake());
    await expect(monthPicker(page)).toContainText('October 2026');
    await page.getByLabel('Search by client name').fill('galerie');
    const box = page.locator('[data-test="invoices-filtered-elsewhere"]');
    await expect(box.getByRole('heading')).toHaveText("None for 'galerie' with work done in October 2026. 1 in other months.");
    // A link button, not a second primary beside Generate.
    await expect(box.getByRole('button', { name: 'Show all months' })).toHaveClass(/btn--link/);
    await box.getByRole('button', { name: 'Show all months' }).click();
    await expect(monthPicker(page)).toContainText('All months');
    await expect(rowsShown(page)).toHaveCount(1);
    await expect(rowsShown(page)).toContainText('2026-001');

    // Nothing anywhere: the search is named.
    await page.getByLabel('Search by client name').fill('zebra');
    await expect(page.locator('[data-test="invoices-filtered-empty"]').getByRole('heading')).toHaveText("No invoices match 'zebra'.");
  });

  test('a filter with no search text says "these filters", in the month and everywhere', async ({ page }) => {
    await open(page, newFake());
    await openMoreFilters(page);
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Issued' }).click();
    await expect(page.locator('[data-test="invoices-filtered-elsewhere"]').getByRole('heading'))
      .toHaveText('None with these filters for work done in October 2026. 1 in other months.');
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Cancelled' }).click();
    await expect(page.locator('[data-test="invoices-filtered-empty"]').getByRole('heading')).toHaveText('No invoices match these filters.');
  });

  test('while a search or filter empty state answers, the drafts line is not drawn; clearing the search brings it back', async ({ page }) => {
    // Design ruling c80875 on #12278: the empty state gives its own count and
    // way out, so the screen offers one "Show all months", not two.
    const fake = newFake();
    fake.invoices.push(draftInvoice(20, '2026-08-04'), draftInvoice(21, null));
    await open(page, fake);
    await expect(monthPicker(page)).toContainText('October 2026');
    await expect(elsewhere(page)).toHaveText('2 drafts are waiting in other months. Show all months');
    const search = page.getByLabel('Search by client name');
    await search.fill('galerie');
    await expect(page.locator('[data-test="invoices-filtered-elsewhere"]')).toBeVisible();
    await expect(elsewhere(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Show all months' })).toHaveCount(1);
    await search.fill('');
    await expect(elsewhere(page)).toHaveText('2 drafts are waiting in other months. Show all months');
    // Nothing anywhere: still no line, whose button would lead to an empty list.
    await search.fill('zebra');
    await expect(page.locator('[data-test="invoices-filtered-empty"]')).toBeVisible();
    await expect(elsewhere(page)).toHaveCount(0);
  });

  test('the empty states say where paid work comes from, and what Generate makes', async ({ page }) => {
    await open(page, newFake());
    // The line names the button by its own words (#12308 row 2, §3.173
    // Decision 51): the quote is the button's label, read here.
    const label = ((await page.locator('[data-test="generate-invoices"]').textContent()) || '').trim();
    expect(label).toMatch(/^Generate invoices for /);
    await expect(page.locator('[data-test="invoices-month-empty"]')).toContainText(
      `“${label}” makes one draft for each paid-work payment of the month. You review each one before it is issued.`,
    );
    const empty = newFake();
    empty.payments = [];
    empty.invoices = [];
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mock(page, empty);
    await page.reload();
    await page.getByRole('tab', { name: 'Invoices' }).click();
    await expect(page.locator('[data-test="invoices-empty"]')).toHaveText(
      /No invoices yet\s*Mark payments as Paid work on the Transactions tab, then generate their invoices from either tab\./,
    );
  });

  test('a draft opens the tab on its work month, where the list files it, never on a month ahead', async ({ page }) => {
    const fake = newFake();
    // October's payment is on a draft whose work was done in September; the
    // other October payments are gone. A second draft is dated December.
    fake.payments = fake.payments.filter((p) => p.id === 1 || p.id === 4);
    fake.payments[0].invoice = { id: 7, status: 'draft', invoice_number: null };
    fake.invoices.push(draftInvoice(7, '2026-09-28', { payment_ids: [1] }), draftInvoice(8, '2026-12-05'));
    await open(page, fake);
    await expect(monthPicker(page)).toContainText('September 2026');
    await expect(rowsShown(page).filter({ hasText: 'Draft' })).toHaveCount(1);
    await expect(elsewhere(page)).toHaveText('1 draft is waiting in other months. Show all months');
  });

  test('the month is set once the list is read, never over zir pick, and nothing shows before it', async ({ page }) => {
    const fake = newFake();
    let release!: () => void;
    fake.holdList = new Promise<void>((r) => (release = r));
    await open(page, fake);
    // Until the list arrives, no list and no empty state: it says it is
    // loading (system_3 #12316 ruling 6).
    await expect(page.locator('[data-test="invoices-loading"]')).toHaveText('Loading invoices…');
    await expect(page.locator('[data-test="invoices-month-empty"], [data-test="invoices-empty"], [data-test="invoice-group"]')).toHaveCount(0);
    await chooseMonth(page, 'September 2026');
    release();
    await expect(rowsShown(page)).toHaveCount(1);
    await expect(monthPicker(page)).toContainText('September 2026');
  });
});

test.describe('#11505 generate, then review one at a time', () => {
  // system_3 #12306 review point 2: in a review the confirmation box is not
  // drawn; the Accept note says the same year sentence instead.
  test('from 1 January the Accept note says the numbers still start with last year', async ({ page }) => {
    const fake = newFake();
    await mock(page, fake);
    await page.clock.setFixedTime(new Date('2027-01-05T12:00:00Z'));
    await seedTrustedSessionAs(page, 'vinoly');
    await page.goto('/member/personal/invoicing');
    await dismissMobileSidebarIfPresent(page);
    await page.getByRole('tab', { name: 'Invoices' }).click();
    await chooseMonth(page, 'October 2026');
    await generateButton(page).click();
    const note = page.locator('[data-test="review-accept-note"]');
    await expect(note).toContainText("Accept issues it as 2026-002 with today's date. Your numbers still start with 2026. To start 2027's with 2027, change the prefix in the Issuer profile first. It can't be changed or deleted afterwards.");
  });

  test('Accept issues, Reject deletes, Later keeps the draft; the counter moves and the line says what happened', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();

    // 1 / 3: the first October payment, prefilled, and what Accept will do.
    await expect(dialog(page)).toContainText('Invoice 1 / 3 · Galerie Nord');
    await expect(editor(page)).toHaveAttribute('data-status', 'draft');
    await expect(description(page)).toHaveValue('Work 1');
    await expect(page.locator('[data-test="review-accept-note"]')).toContainText("Accept issues it as 2026-002 with today's date. It can't be changed or deleted afterwards. Reject deletes this draft: the payment stays without an invoice and is offered again next time.");
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/invoicing/invoices/generate', body: JSON.stringify({ month: '2026-10' }) });
    // Three drafts exist and nothing has a number yet.
    expect(fake.invoices.filter((i) => i.status === 'draft').map((i) => i.id)).toEqual([10, 11, 12]);
    expect(fake.next).toBe(2);

    fake.requests.length = 0;
    await page.locator('[data-test="review-accept"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 3');
    // Saved as shown, then issued: exactly those two writes, in that order.
    expect(writes(fake)).toEqual(['PUT /invoices/10', 'POST /invoices/10/issue']);
    expect(fake.invoices.find((i) => i.id === 10)).toMatchObject({ status: 'issued', invoice_number: '2026-002' });
    await expect(description(page)).toHaveValue('Work 2');
    await expect(page.locator('[data-test="review-accept-note"]')).toContainText('2026-003');

    fake.requests.length = 0;
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="review-reject"]').click();
    await expect(dialog(page)).toContainText('Invoice 3 / 3');
    expect(writes(fake)).toEqual(['DELETE /invoices/11']);
    expect(fake.invoices.some((i) => i.id === 11)).toBe(false);

    fake.requests.length = 0;
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="review-later"]').click();
    await expect(dialog(page)).toBeHidden();
    expect(writes(fake)).toEqual(['PUT /invoices/12']);
    expect(fake.invoices.find((i) => i.id === 12)).toMatchObject({ status: 'draft', invoice_number: null });
    // One number was drawn, by the one Accept.
    expect(fake.next).toBe(3);

    await expect(summary(page)).toHaveText('October 2026: 1 issued, 1 rejected, 1 left as a draft.');
    // The month now holds the issued invoice and the draft; the rejected
    // payment is free again and the draft waits for a second look.
    await expect(page.locator('[data-test="invoice-row"]')).toHaveCount(2);
    await expect(scope(page)).toHaveText('1 payment to draft · 1 draft waiting');
    await expect(generateButton(page)).toHaveText('Generate invoices for October 2026');

    // The line is about the last review, so the tab's next action clears it.
    await chooseMonth(page, 'September 2026');
    await expect(summary(page)).toHaveCount(0);
  });

  // system_3 #11554: a review is the same draft editor, so the address the
  // invoice will print is read here too, before Accept.
  test('a review shows the address the invoice will print, with Reject, Later and Accept below', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();
    await expect(editor(page)).toHaveAttribute('data-status', 'draft');
    await expect(page.locator('[data-test="draft-client-address"] span').first()).toHaveText('Address on the invoice');
    await expect(page.locator('[data-test="draft-client-address-line"]')).toHaveText(['Nordweg 2', '13353 Berlin']);
    await expect(page.locator('[data-test="review-actions"]')).toBeVisible();
  });

  test('a draft of the month that no listed payment points at is reviewed too', async ({ page }) => {
    const fake = newFake();
    // Its payment is not in the list the page read (payment 9), so no row
    // names the draft; the server's list says it covers one.
    fake.invoices.push({ id: 5, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
      service_date_from: '2026-10-01T00:00:00Z', service_date_to: '2026-10-01T00:00:00Z', vat_rate_bp: 1900, total_cents: 5000, currency: 'EUR', payment_ids: [9],
      line_items: [{ id: 500, position: 1, description: 'By hand', quantity_milli: 1000, unit_price_cents: 5000, line_total_cents: 5000 }] });
    await open(page, fake);
    await expect(scope(page)).toHaveText('3 payments to draft · 1 draft waiting');
    await generateButton(page).click();
    // 1 October comes before the 3rd: that draft is first of four.
    await expect(dialog(page)).toContainText('Invoice 1 / 4');
    await expect(description(page)).toHaveValue('By hand');
  });

  // system_3 #12318 ruling 5: a draft that covers no payment (its payment
  // was removed) cannot be issued, so the review neither counts, opens nor
  // sums it up.
  test('a draft of the month that covers no payment is not counted, reviewed or summed up', async ({ page }) => {
    const fake = newFake();
    fake.invoices.push({ id: 5, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
      service_date_from: '2026-10-01T00:00:00Z', service_date_to: '2026-10-01T00:00:00Z', vat_rate_bp: 1900, total_cents: 5000, currency: 'EUR', payment_ids: [],
      line_items: [{ id: 500, position: 1, description: 'By hand', quantity_milli: 1000, unit_price_cents: 5000, line_total_cents: 5000 }] });
    await open(page, fake);
    await expect(scope(page)).toHaveText('3 payments to draft');
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    await expect(description(page)).toHaveValue('Work 1');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(summary(page)).toHaveText('October 2026: 3 left as drafts.');
    // It stays a draft in the list, where ze can open or delete it.
    expect(fake.invoices.find((i) => i.id === 5)).toMatchObject({ status: 'draft' });
  });

  // A list row without payment_count says nothing about its payments, so
  // the draft stays in, as before #12318 (plan review c86438 point a).
  test('a server that sends no payment_count leaves every draft in the count and the review', async ({ page }) => {
    const fake = newFake();
    fake.noPaymentCount = true;
    fake.invoices.push({ id: 5, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
      service_date_from: '2026-10-01T00:00:00Z', service_date_to: '2026-10-01T00:00:00Z', vat_rate_bp: 1900, total_cents: 5000, currency: 'EUR', payment_ids: [],
      line_items: [{ id: 500, position: 1, description: 'By hand', quantity_milli: 1000, unit_price_cents: 5000, line_total_cents: 5000 }] });
    await open(page, fake);
    await expect(scope(page)).toHaveText('3 payments to draft · 1 draft waiting');
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 4');
    await expect(description(page)).toHaveValue('By hand');
  });

  test('a second press reviews the draft left from before together with the new one', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    await page.locator('[data-test="review-reject"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 3');
    // Closed part way: the two not decided stay drafts.
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(summary(page)).toHaveText('October 2026: 1 rejected, 2 left as drafts.');
    await expect(scope(page)).toHaveText('1 payment to draft · 2 drafts waiting');

    await generateButton(page).click();
    // The rejected payment (3 October) is drafted again and comes first by
    // date; the two drafts from before follow.
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    await expect(description(page)).toHaveValue('Work 1');
    expect(fake.invoices.filter((i) => i.status === 'draft').map((i) => i.id)).toEqual([11, 12, 13]);
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="review-later"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 3');
    await expect(description(page)).toHaveValue('Work 2');
  });

  test('an Accept the server refuses says why and stays on that invoice', async ({ page }) => {
    const fake = newFake();
    fake.refuseIssue[10] = 'The client has no postal address; an invoice over 250.00 € must name it.';
    await open(page, fake);
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    await page.locator('[data-test="review-accept"]').click();
    // In the app's words, from the refusal's figures (system_3 #12274).
    await expect(page.locator('[data-test="invoice-error"]')).toHaveText(
      "This invoice totals €300.00. Above €250.00 an invoice needs the client's postal address. Add it under Clients.",
    );
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    expect(fake.invoices.find((i) => i.id === 10)).toMatchObject({ status: 'draft' });
    expect(fake.next).toBe(2);
    // Ze can pass over it and go on.
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="review-later"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 3');
  });

  test('what ze types in a draft is what Accept issues', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    await description(page).fill('Wandbild, Oktober');
    await page.locator('[data-test="review-accept"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 3');
    const put = fake.requests.find((r) => r.method === 'PUT' && r.path === '/invoicing/invoices/10')!;
    expect(JSON.parse(put.body).line_items[0].description).toBe('Wandbild, Oktober');
  });

  test('a generation the server fails says so and opens nothing', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await page.route(/\/api\/invoicing\/invoices\/generate$/, (route) => json(route, 500, { error: { code: 'server_error', message: 'Error generating invoices' } }));
    await generateButton(page).click();
    await expect(page.locator('[data-test="generate-error"]')).toContainText('The invoices could not be generated');
    await expect(dialog(page)).toBeHidden();
    await expect(generateButton(page)).toBeEnabled();
  });

  test('an invoice opened from the list is not a review: the two-press issue stays', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();

    await page.locator('[data-test="invoice-row"]').first().click();
    await expect(dialog(page)).toContainText('Draft invoice');
    await expect(page.locator('[data-test="review-accept"]')).toHaveCount(0);
    await expect(page.locator('[data-test="review-accept-note"]')).toHaveCount(0);
    await expect(page.locator('[data-test="draft-issue"]')).toBeVisible();
    await expect(page.locator('[data-test="draft-delete"]')).toBeVisible();
  });
});

test.describe('#11505 on a phone', () => {
  test('at 390×844 the month, its count and Generate are on the first screen, with nothing sideways', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, newFake());
    for (const el of [monthPicker(page), generateButton(page), scope(page)]) {
      await expect(el).toBeVisible();
      const box = (await el.boundingBox())!;
      expect(box.y + box.height, 'on the first screen').toBeLessThanOrEqual(844);
      expect(box.x, 'inside the left edge').toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, 'inside the right edge').toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    // The three share one row, Reject on the left and Accept last, at 390 and
    // at 360 (design ack c70970).
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      const [reject, later, accept] = await Promise.all(
        ['review-reject', 'review-later', 'review-accept'].map(async (name) => (await page.locator(`[data-test="${name}"]`).boundingBox())!),
      );
      expect(reject.x, `${width}: Reject inside the left edge`).toBeGreaterThanOrEqual(0);
      expect(accept.x + accept.width, `${width}: Accept inside the right edge`).toBeLessThanOrEqual(width);
      expect(Math.abs(reject.y - accept.y), `${width}: one row`).toBeLessThanOrEqual(2);
      expect(Math.abs(later.y - accept.y), `${width}: one row`).toBeLessThanOrEqual(2);
      expect(reject.x + reject.width, `${width}: Reject, then Later`).toBeLessThanOrEqual(later.x);
      expect(later.x + later.width, `${width}: Later, then Accept`).toBeLessThanOrEqual(accept.x);
    }
  });

  test('on a phone the month and Generate come before the other filters', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, newFake());
    const month = (await monthPicker(page).boundingBox())!;
    const button = (await generateButton(page).boundingBox())!;
    const search = (await page.locator('[data-test="filter-search"]').boundingBox())!;
    expect(month.y + month.height, 'the month, then Generate').toBeLessThanOrEqual(button.y);
    expect(button.y + button.height, 'Generate, then the other filters').toBeLessThanOrEqual(search.y);
    // Both at the panel's full width.
    expect(Math.abs(month.width - button.width)).toBeLessThanOrEqual(2);
    expect(month.width).toBeGreaterThan(300);
  });
});

test.describe('#11505 on a wide screen', () => {
  test.skip(({ isMobile }) => isMobile, 'a desktop width on a desktop browser');

  for (const width of [1280, 1440]) {
    test(`at ${width} the month starts the toolbar, Generate ends its row, and the other filters keep their own row`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, newFake());
      const panel = (await page.locator('[data-test="invoices-panel"]').boundingBox())!;
      const month = (await monthPicker(page).boundingBox())!;
      // The search field's own border box: its input sits inside, after the icon.
      const search = (await page.locator('.filter-field--search').boundingBox())!;
      const button = (await generateButton(page).boundingBox())!;
      const line = (await scope(page).boundingBox())!;
      expect(Math.abs(month.x - panel.x), 'the month starts at the left edge').toBeLessThanOrEqual(1);
      expect(Math.abs(button.x + button.width - (panel.x + panel.width)), 'Generate ends at the right edge').toBeLessThanOrEqual(1);
      expect(Math.abs(button.y - month.y), 'Generate sits on the picker\'s line').toBeLessThanOrEqual(3);
      expect(line.y, 'its scope hangs under it').toBeGreaterThanOrEqual(button.y + button.height);
      expect(search.y, 'the other filters are the next row').toBeGreaterThanOrEqual(line.y + line.height);
      expect(Math.abs(search.x - panel.x), 'and start at the same left edge').toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});

/** Generating from Transactions (system_3 #11506, epic #11497 items 2a and
 *  2c; §3.159 Decision 4): the ticked rows, or one row, go to the same
 *  endpoint as payment ids and into the same review. */
async function openTransactions(page: Page, fake: Fake): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  // Not Create invoice: below 640px the selection's actions are absent until
  // a row is ticked (§3.157 Decision 2, system_3 #11371).
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  await expect(page.locator('[data-row-key="p1"]')).toBeVisible();
}

// A row's tick, found by its row: a hand entry's tick is named by its date
// and "who · what", never by its made-up M-… id (#11567, #12257).
const tickBox = (page: Page, id: number) => txnRow(page, id).getByRole('checkbox', { name: /^Select / });
const tick = (page: Page, id: number) => tickBox(page, id).check();
const generateSelected = (page: Page) => page.locator('[data-test="generate-selected"]');
const createInvoice = (page: Page) => page.locator('[data-test="create-invoice"]');
const generateHint = (page: Page) => page.locator('[data-test="generate-hint"]');
const pairCaption = (page: Page) => page.locator('[data-test="create-invoice-hint"]');
// A Transactions row: a table row on desktop, a card on a phone.
const txnRow = (page: Page, id: number) => page.locator(`[data-row-key="p${id}"]`);
const rowGenerate = (page: Page, id: number) => txnRow(page, id).locator('[data-test="row-generate"]');

test.describe('#11506 Generate invoices for the ticked Transactions rows', () => {
  // The toolbar as it is from 640px. Below that the same actions are a bar at
  // the bottom of the screen with its own labels: '#11371 the phone's
  // selection bar', further down, covers that.
  test.skip(({ isMobile }) => isMobile, 'the desktop toolbar; the phone has its own bar (#11371)');

  test('it is the toolbar\'s one primary, after Create invoice, and both wait for a Paid work selection', async ({ page }) => {
    await openTransactions(page, newFake());
    await expect(generateSelected(page)).toHaveClass(/btn--primary/);
    await expect(createInvoice(page)).toHaveClass(/btn--secondary/);
    await expect(generateSelected(page)).toHaveText('Generate invoices');
    await expect(generateSelected(page)).toBeDisabled();
    await expect(createInvoice(page)).toBeDisabled();
    // Disabled for one reason, said once: both buttons point at the same line
    // (§3.114; design_agent c71081).
    await expect(pairCaption(page)).toHaveText('Select transactions to set their category or remove them, or paid-work payments to invoice them.');
    await expect(generateSelected(page)).toHaveAttribute('aria-describedby', 'create-invoice-hint');
    await expect(createInvoice(page)).toHaveAttribute('aria-describedby', 'create-invoice-hint');
    await expect(generateHint(page)).toHaveCount(0);
    // Create invoice, then Generate invoices: the primary is last in reading
    // order, on a row or stacked.
    const create = (await createInvoice(page).boundingBox())!;
    const gen = (await generateSelected(page).boundingBox())!;
    expect(gen.x + gen.y * 10000).toBeGreaterThan(create.x + create.y * 10000);

    // A gift in the selection: neither acts, and the line says why.
    await tick(page, 1);
    await tick(page, 5);
    await expect(generateSelected(page)).toBeDisabled();
    // The reason names the one row, as its row names it (#12286).
    await expect(pairCaption(page)).toHaveText('1 of the 2 selected is not Paid work: Galerie Nord, €500.00. Deselect it to create or generate invoices.');
    await expect(generateSelected(page)).toHaveAttribute('aria-describedby', 'create-invoice-hint');
    await expect(generateHint(page)).toHaveCount(0);
    await tick(page, 6);
    await expect(pairCaption(page)).toHaveText('2 of the 3 selected are not Paid work. Deselect them to create or generate invoices.');
    // Unticked, the one Paid work row left is enough and the caption goes.
    await tickBox(page, 5).uncheck();
    await tickBox(page, 6).uncheck();
    await expect(generateSelected(page)).toBeEnabled();
    await expect(pairCaption(page)).toHaveCount(0);
    await expect(generateHint(page)).toHaveCount(0);
  });

  // The count is what the review will show (Design ack c71060). A payment on
  // an issued invoice has no checkbox, so this needs a list that lags the
  // server: the row says it is on an issued invoice, the flag does not yet.
  test('a ticked payment that already has an issued invoice is not counted, and alone it disables Generate with the reason', async ({ page }) => {
    const fake = newFake();
    Object.assign(fake.payments.find((p) => p.id === 3)!, { on_invoice: true, on_issued_invoice: false, invoice: { id: 99, status: 'issued', invoice_number: '2026-099' } });
    await openTransactions(page, fake);
    await tick(page, 3);
    await expect(generateSelected(page)).toBeDisabled();
    // Generate's own reason keeps its own line, and Generate points at it.
    await expect(generateHint(page)).toHaveText('Every selected payment already has an invoice.');
    await expect(generateSelected(page)).toHaveAttribute('aria-describedby', 'generate-hint');
    await expect(pairCaption(page)).toHaveCount(0);
    await tick(page, 1);
    await expect(generateSelected(page)).toHaveText('Generate invoice');
    await expect(generateSelected(page)).toBeEnabled();
  });

  test('the label counts the invoices, and with two or more the line tells the pair apart', async ({ page }) => {
    await openTransactions(page, newFake());
    await tick(page, 2);
    await expect(generateSelected(page)).toHaveText('Generate invoice');
    await expect(page.locator('[data-test="generate-pair-hint"]')).toHaveCount(0);
    await tick(page, 1);
    await tick(page, 3);
    await expect(generateSelected(page)).toHaveText('Generate 3 invoices');
    await expect(createInvoice(page)).toHaveText('Create invoice from 3 payments');
    await expect(page.locator('[data-test="generate-pair-hint"]')).toHaveText('Generate makes one invoice per payment. Create invoice puts all 3 on one.');
  });

  test('two ticked rows become two drafts, reviewed one at a time; the line says what happened and nothing stays ticked', async ({ page }) => {
    const fake = newFake();
    await openTransactions(page, fake);
    await tick(page, 3);
    await tick(page, 1);
    await generateSelected(page).click();

    // The ids in the order ze ticked them; the server orders the drafts.
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/invoicing/invoices/generate', body: JSON.stringify({ payment_ids: [3, 1] }) });
    await expect(dialog(page)).toContainText('Invoice 1 / 2 · Galerie Nord');
    await expect(description(page)).toHaveValue('Work 1');
    // Drafts only: no number is drawn by the press.
    expect(fake.invoices.filter((i) => i.status === 'draft')).toHaveLength(2);
    expect(fake.next).toBe(2);
    // The October payment that was not ticked got nothing.
    expect(fake.payments.find((p) => p.id === 2)!.invoice).toBeNull();

    fake.requests.length = 0;
    await page.locator('[data-test="review-accept"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 2');
    await expect(description(page)).toHaveValue('Work 3');
    expect(writes(fake)).toEqual(['PUT /invoices/10', 'POST /invoices/10/issue']);
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="review-later"]').click();
    await expect(dialog(page)).toBeHidden();

    await expect(summary(page)).toHaveText('2 invoices: 1 issued, 1 left as a draft.');
    await expect(tickBox(page, 3)).not.toBeChecked();
    await expect(generateSelected(page)).toHaveText('Generate invoices');
    // The line is about the last review: the next tick clears it.
    await tick(page, 2);
    await expect(summary(page)).toHaveCount(0);
  });

  test('a ticked payment already on a draft is not drafted twice: its draft joins the review', async ({ page }) => {
    const fake = newFake();
    fake.invoices.push({
      id: 7, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
      service_date_from: '2026-10-12T00:00:00Z', service_date_to: '2026-10-12T00:00:00Z', vat_rate_bp: 1900, total_cents: 20000, currency: 'EUR', payment_ids: [2],
    });
    Object.assign(fake.payments.find((p) => p.id === 2)!, { on_invoice: true, invoice: { id: 7, status: 'draft', invoice_number: null } });
    await openTransactions(page, fake);
    await tick(page, 1);
    await tick(page, 2);
    await generateSelected(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 2');
    // One new draft, for payment 1; payment 2 keeps the draft it had.
    expect(fake.invoices.filter((i) => i.status === 'draft').map((i) => i.id).sort((a, b) => a - b)).toEqual([7, 10]);
    await page.locator('[data-test="review-later"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 2');
    await expect(description(page)).toHaveValue('Work 2');
  });

  test('a generation the server fails says so, opens nothing and keeps the ticks', async ({ page }) => {
    const fake = newFake();
    await openTransactions(page, fake);
    await page.route(/\/api\/invoicing\/invoices\/generate$/, (route) => json(route, 500, { error: { code: 'server_error', message: 'Error generating invoices' } }));
    await tick(page, 1);
    await generateSelected(page).click();
    await expect(page.locator('[data-test="generate-error"]')).toContainText('The invoices could not be generated');
    await expect(dialog(page)).toBeHidden();
    await expect(tickBox(page, 1)).toBeChecked();
    await expect(generateSelected(page)).toBeEnabled();
  });
});

test.describe('#11506 Generate invoice on a Transactions row', () => {
  test('a Paid work payment with no invoice carries the button; a row with an invoice shows it; any other row shows nothing', async ({ page }) => {
    await openTransactions(page, newFake());
    for (const id of [1, 2, 3]) {
      await expect(rowGenerate(page, id)).toHaveText('Generate invoice');
      await expect(rowGenerate(page, id)).toHaveClass(/btn--secondary/);
      await expect(txnRow(page, id).locator('[data-test="row-invoice"]')).toHaveCount(0);
    }
    // Already invoiced: the invoice, and no button.
    await expect(rowGenerate(page, 4)).toHaveCount(0);
    await expect(txnRow(page, 4).locator('[data-test="row-invoice"]')).toContainText('2026-001');
    // A gift and an "other": neither, because nothing on the row would enable it.
    for (const id of [5, 6]) {
      await expect(rowGenerate(page, id)).toHaveCount(0);
      await expect(txnRow(page, id).locator('[data-test="row-invoice"]')).toHaveCount(0);
    }
    // The row's Client select is gone on every row.
    await expect(page.getByRole('combobox', { name: /^Client for / })).toHaveCount(0);
  });

  test('one press drafts that payment only and opens the review at 1 / 1; the ticks elsewhere stay', async ({ page }) => {
    const fake = newFake();
    await openTransactions(page, fake);
    await tick(page, 3);
    await rowGenerate(page, 2).click();
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/invoicing/invoices/generate', body: JSON.stringify({ payment_ids: [2] }) });
    await expect(dialog(page)).toContainText('Invoice 1 / 1 · Galerie Nord');
    await expect(description(page)).toHaveValue('Work 2');
    expect(fake.invoices.filter((i) => i.status === 'draft').map((i) => i.payment_ids)).toEqual([[2]]);
    expect(fake.next).toBe(2);

    fake.requests.length = 0;
    await page.locator('[data-test="review-accept"]').click();
    await expect(dialog(page)).toBeHidden();
    expect(writes(fake)).toEqual(['PUT /invoices/10', 'POST /invoices/10/issue']);
    // One invoice needs no count repeated.
    await expect(summary(page)).toHaveText('1 invoice: issued.');
    // The row now shows its invoice where the button was.
    await expect(rowGenerate(page, 2)).toHaveCount(0);
    await expect(txnRow(page, 2).locator('[data-test="row-invoice"]')).toContainText('2026-002');
    // The row ze had ticked for something else is still ticked.
    await expect(tickBox(page, 3)).toBeChecked();
  });

  test('rejected, the payment is free again and its row offers the button again', async ({ page }) => {
    const fake = newFake();
    await openTransactions(page, fake);
    await rowGenerate(page, 1).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 1');
    await page.locator('[data-test="review-reject"]').click();
    await expect(dialog(page)).toBeHidden();
    await expect(summary(page)).toHaveText('1 invoice: rejected.');
    expect(fake.invoices.filter((i) => i.status === 'draft')).toHaveLength(0);
    await expect(rowGenerate(page, 1)).toBeVisible();
  });
});

test.describe('#11506 the client on a desktop row', () => {
  test.skip(({ isMobile }) => isMobile, 'the phone card already reads the client as text (#11019-A4)');

  // Since system_3 #12275 (ruling 2) the client is on the row's one muted
  // line, and only when it is not the payer: a payer who is the client prints
  // the name once.
  test('reads as text under who, and a payment with none says "No client" in muted ink', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openTransactions(page, newFake());
    await expect(txnRow(page, 1).locator('[data-test="row-who"]')).toHaveText('Galerie Nord');
    await expect(txnRow(page, 1).locator('[data-test="row-client"]')).toHaveCount(0);
    await expect(txnRow(page, 6).locator('[data-test="row-client"]')).toHaveText('No client');
    await expect(txnRow(page, 6).locator('[data-test="row-detail"]')).toHaveClass(/muted/);
    await expect(page.getByRole('columnheader', { name: 'Invoice', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Client', exact: true })).toHaveCount(0);
  });

  for (const width of [1280, 1440]) {
    test(`at ${width} with three ticked no button label wraps and the pair ends with the primary`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openTransactions(page, newFake());
      for (const id of [1, 2, 3]) await tick(page, id);
      await expect(generateSelected(page)).toHaveText('Generate 3 invoices');
      const oneLine = async (sel: string) => {
        const box = (await page.locator(sel).first().boundingBox())!;
        return box.height;
      };
      // One text line each: a wrapped label would double the button's height.
      const heights = [await oneLine('[data-test="create-invoice"]'), await oneLine('[data-test="generate-selected"]'), await oneLine('[data-test="bulk-remove"]')];
      expect(Math.max(...heights) - Math.min(...heights), 'all three buttons one line high').toBeLessThanOrEqual(1);
      const create = (await createInvoice(page).boundingBox())!;
      const gen = (await generateSelected(page).boundingBox())!;
      expect(gen.y, 'the pair shares a row').toBe(create.y);
      expect(gen.x, 'the primary is rightmost').toBeGreaterThan(create.x + create.width - 1);
      expect(await rowGenerate(page, 1).evaluate((el) => el.scrollWidth <= el.clientWidth), 'the row button fits its column').toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});

test.describe('#11506 on a phone', () => {
  test('at 390×844 the card\'s button generates and does not open the card', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fake = newFake();
    await openTransactions(page, fake);
    await rowGenerate(page, 1).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 1');
    // The review, not Edit payment.
    await expect(editor(page)).toBeVisible();
    expect(writes(fake)).toEqual(['POST /invoices/generate']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

// system_3 #11371 (§3.157 Decision 2 as ruled in c71227 and c71232 on #11019):
// below 640px the selection's actions are a bar pinned to the bottom of the
// screen, there only while a row is ticked.
test.describe('#11371 the phone\'s selection bar', () => {
  const bar = (page: Page) => page.locator('[data-test="selection-bar"]');
  const remove = (page: Page) => page.locator('[data-test="bulk-remove"]');
  const lead = (page: Page) => page.locator('[data-test="bar-pair-lead"]');
  const many = () => {
    const fake = newFake();
    for (let i = 21; i <= 32; i += 1) fake.payments.push(payment(i, `2026-10-${String(i - 10).padStart(2, '0')}`));
    return fake;
  };
  const barBox = async (page: Page) => (await bar(page).boundingBox())!;
  // A quarter of the screen height (§3.122 P6).
  const cap = (height: number) => Math.floor(height / 4);

  for (const [width, height] of [[390, 844], [360, 740]] as const) {
    test(`at ${width}×${height} nothing shows until a row is ticked, and ticking does not move the row`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openTransactions(page, newFake());
      await expect(bar(page)).toHaveCount(0);
      // With nothing ticked the actions and their caption are not on the page.
      for (const id of ['bulk-category', 'bulk-remove', 'create-invoice', 'generate-selected', 'create-invoice-hint']) {
        await expect(page.locator(`[data-test="${id}"]`), id).toHaveCount(0);
      }
      const row = page.locator('[data-row-key="p3"]');
      await row.scrollIntoViewIfNeeded();
      const before = (await row.boundingBox())!.y;
      await tick(page, 3);
      await expect(bar(page)).toBeVisible();
      expect(Math.abs((await row.boundingBox())!.y - before), 'the ticked row stays under the finger').toBeLessThanOrEqual(1);
      // Pinned: the bar's bottom edge is the screen's.
      const b = await barBox(page);
      expect(Math.abs(b.y + b.height - height)).toBeLessThanOrEqual(1);
      expect(Math.abs(b.width - width)).toBeLessThanOrEqual(1);
      // Unticked, it goes.
      await tickBox(page, 3).uncheck();
      await expect(bar(page)).toHaveCount(0);
    });

    test(`at ${width}×${height} every steady state fits a quarter of the screen`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openTransactions(page, many());

      // One row ticked: the primary alone, at full width, with no lead line.
      await tick(page, 21);
      await expect(generateSelected(page)).toHaveText('Generate invoice');
      await expect(generateSelected(page)).toHaveClass(/btn--primary/);
      await expect(createInvoice(page)).toHaveCount(0);
      await expect(lead(page)).toHaveCount(0);
      const one = await barBox(page);
      const gen1 = (await generateSelected(page).boundingBox())!;
      expect(gen1.width, 'the lone primary takes the row').toBeGreaterThan(one.width - 40);
      expect(one.height, 'one ticked').toBeLessThanOrEqual(cap(height));

      // Row 1: the count stays whole, in the short form, beside Remove.
      const trigger = page.locator('[data-test="selection-bar"] .set-category [role="combobox"]');
      await expect(trigger).toContainText('Set category (1)');
      await expect(trigger).toHaveAccessibleName('Set category of 1 selected');
      const t = (await trigger.boundingBox())!;
      const r = (await remove(page).boundingBox())!;
      expect(Math.abs(t.y - r.y), 'Set category and Remove share a row').toBeLessThanOrEqual(2);
      expect(await trigger.evaluate((el) => [...el.querySelectorAll('*')].every((n) => (n as HTMLElement).scrollWidth <= (n as HTMLElement).clientWidth + 1) && el.getBoundingClientRect().height < 40), 'the text is not cut or wrapped').toBe(true);

      // Twelve ticked: the pair, two-digit labels on one line. No lead line
      // stands over it; the accessible names carry the verb (design ruling
      // c81392 on system_3 #12286).
      for (let id = 22; id <= 32; id += 1) await tick(page, id);
      await expect(trigger).toContainText('Set category (12)');
      await expect(lead(page)).toHaveCount(0);
      await expect(createInvoice(page)).toHaveText('As 1 invoice');
      await expect(createInvoice(page)).toHaveClass(/btn--secondary/);
      await expect(createInvoice(page)).toHaveAccessibleName('Create one invoice from the 12 selected payments');
      await expect(generateSelected(page)).toHaveText('As 12 invoices');
      await expect(generateSelected(page)).toHaveAccessibleName('Generate one invoice for each of the 12 selected payments');
      const c = (await createInvoice(page).boundingBox())!;
      const g = (await generateSelected(page).boundingBox())!;
      expect(Math.abs(c.y - g.y), 'the pair shares a row').toBeLessThanOrEqual(1);
      expect(g.x, 'the primary is on the right').toBeGreaterThan(c.x);
      expect(Math.abs(c.width - g.width), 'two equal columns').toBeLessThanOrEqual(1);
      expect(Math.max(c.height, g.height), 'neither label wraps').toBeLessThan(40);
      expect(await trigger.evaluate((el) => el.getBoundingClientRect().height < 40 && [...el.querySelectorAll('*')].every((n) => (n as HTMLElement).scrollWidth <= (n as HTMLElement).clientWidth + 1)), 'the two-digit count is not cut').toBe(true);
      expect((await barBox(page)).height, 'twelve ticked').toBeLessThanOrEqual(cap(height));

      // Remove armed: it takes row 1 alone until confirmed or disarmed.
      await remove(page).click();
      await expect(remove(page)).toHaveText('Remove 12 transactions');
      await expect(page.locator('[data-test="bulk-category"]')).toHaveCount(0);
      const armed = (await remove(page).boundingBox())!;
      expect(armed.width).toBeGreaterThan((await barBox(page)).width - 40);
      expect((await barBox(page)).height, 'Remove armed').toBeLessThanOrEqual(cap(height));
      // A change of selection disarms it, and Set category is back.
      await page.waitForTimeout(700); // a press within 600 ms of arming is not taken anywhere (system_3 #12313)
      await tickBox(page, 32).uncheck();
      await expect(remove(page)).toHaveText('Remove (11)');
      await expect(page.locator('[data-test="bulk-category"]')).toHaveCount(1);

      // The longest caption: a row that is not Paid work among the ticked.
      await tick(page, 5);
      // No button could act, so the invoice row gives way to its reason
      // (design ack c81378 item 7 on #12286).
      await expect(page.locator('[data-test="selection-bar"] [data-test="create-invoice-hint"]')).toHaveText('1 of the 12 selected is not Paid work: Galerie Nord, €500.00. Deselect it to invoice these.');
      await expect(generateSelected(page)).toHaveCount(0);
      await expect(createInvoice(page)).toHaveCount(0);
      await expect(lead(page)).toHaveCount(0);
      const notPaidWork = (await barBox(page)).height;
      test.info().annotations.push({ type: 'bar-height', description: `not Paid work caption: ${Math.round(notPaidWork)}px` });
      expect(notPaidWork, 'with the two-line caption').toBeLessThanOrEqual(cap(height));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }

  test('the pair\'s primary generates for the ticked rows and the bar goes when the review opens', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fake = newFake();
    await openTransactions(page, fake);
    await tick(page, 1);
    await tick(page, 2);
    await tick(page, 3);
    await expect(generateSelected(page)).toHaveText('As 3 invoices');
    await generateSelected(page).click();
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/invoicing/invoices/generate', body: JSON.stringify({ payment_ids: [1, 2, 3] }) });
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    // The generation went through, so nothing stays ticked and the bar is gone.
    await expect(bar(page)).toHaveCount(0);
  });

  test('a failure is said at the top of the bar, the ticks stay, and the list can scroll its last card above the bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fake = newFake();
    await openTransactions(page, fake);
    await page.route(/\/api\/invoicing\/invoices\/generate$/, (route) => json(route, 500, { error: { code: 'server_error', message: 'Error generating invoices' } }));
    await tick(page, 1);
    await tick(page, 2);
    await generateSelected(page).click();
    const error = page.locator('[data-test="selection-bar"] [data-test="generate-error"]');
    await expect(error).toContainText('The invoices could not be generated');
    await expect(error).toHaveAttribute('role', 'alert');
    await expect(error).toBeInViewport();
    // It leads the bar: above the controls.
    expect((await error.boundingBox())!.y).toBeLessThan((await remove(page).boundingBox())!.y);
    await expect(tickBox(page, 1)).toBeChecked();
    // No second copy of the line outside the bar.
    await expect(page.locator('[data-test="generate-error"]')).toHaveCount(1);

    // The list is padded by the bar's height, so its last card clears the bar.
    const b = await barBox(page);
    const padding = await page.locator('[data-test="payments-panel"]').evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
    expect(Math.abs(padding - b.height), 'the list\'s bottom padding is the bar\'s height').toBeLessThanOrEqual(1);
    // Scrolled to its end, the list's last month ends above the bar. (The
    // month groups are measured, not the cards: a folded month's cards keep
    // a box although nothing of them shows.)
    const lastBottom = await page.locator('[data-test="payments-panel"]').evaluate((panel) => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      const groups = panel.querySelectorAll('.ledger-group');
      return groups[groups.length - 1].getBoundingClientRect().bottom;
    });
    expect(lastBottom, 'the list ends above the bar').toBeLessThanOrEqual((await barBox(page)).y + 1);
  });

  test('from 640px nothing changes: the actions sit in the toolbar with nothing ticked, and there is no bar', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a desktop width on a desktop browser');
    await page.setViewportSize({ width: 1280, height: 900 });
    await openTransactions(page, newFake());
    await expect(bar(page)).toHaveCount(0);
    await expect(createInvoice(page)).toBeVisible();
    await expect(generateSelected(page)).toHaveText('Generate invoices');
    await tick(page, 1);
    await tick(page, 2);
    await expect(bar(page)).toHaveCount(0);
    await expect(createInvoice(page)).toHaveText('Create invoice from 2 payments');
    await expect(generateSelected(page)).toHaveText('Generate 2 invoices');
    await expect(page.locator('[data-test="bulk-category"]')).toContainText('Set category of 2 selected');
    await expect(lead(page)).toHaveCount(0);
  });
});

// system_3 #11670 (A3 of #11632; §3.166, cited as #11629): the invoice editor
// asks before an exit throws away what was typed: a draft's fields, or a
// typed Storno reason. Each draft of a review, and each just-decided one,
// opens and moves on without asking; while a step's write runs no exit
// closes, the ✕ included.
test.describe('#11670 the invoice editor asks before an exit throws away what was typed', () => {
  const ask = (page: Page) => page.locator('[data-test="unsent-ask"]');
  const closeX = (page: Page) => dialog(page).getByRole('button', { name: 'Close dialog' });
  // Esc is pressed from a plain field: in the description, a combobox, the
  // first Esc closes its suggestions, as it should.
  const quantity = (page: Page) => page.getByRole('textbox', { name: 'Quantity, line 1' });
  const openIssued = async (page: Page) => {
    if (!(await monthPicker(page).innerText()).includes('All months')) await chooseMonth(page, 'All months');
    await page.locator('[data-test="invoice-row"]:visible').filter({ hasText: '2026-001' }).first().click();
    await expect(editor(page)).toHaveAttribute('data-status', 'issued');
  };

  test('a review: each draft opens without asking; an edit asks on Esc, ✕ and Back; Keep editing keeps it; put back closes', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    // Untouched, Later moves on without asking.
    fake.requests.length = 0;
    await page.locator('[data-test="review-later"]').click();
    await expect(dialog(page)).toContainText('Invoice 2 / 3');
    await expect(ask(page)).toHaveCount(0);

    await quantity(page).fill('2');
    await page.keyboard.press('Escape');
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await closeX(page).click();
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await page.goBack();
    await expect(ask(page)).toBeVisible();
    await expect(page).toHaveURL(/\/member\/personal\/invoicing/);
    await page.locator('[data-test="unsent-keep"]').click();
    await expect(quantity(page)).toHaveValue('2');
    // Accept saves what is on screen, then moves on without asking. A
    // quantity of 2 makes a difference from the payment, so Accept takes a
    // second press after the first has settled (system_3 #12274).
    const accept = page.locator('[data-test="review-accept"]');
    await expect(accept).toHaveText('Accept with this difference');
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await accept.click();
    await expect(accept).toHaveText('Issue now');
    await page.waitForTimeout(700);
    await accept.click();
    await expect(dialog(page)).toContainText('Invoice 3 / 3');
    await expect(ask(page)).toHaveCount(0);
    // Typed and put back: Esc closes at once.
    const was = await quantity(page).inputValue();
    await quantity(page).fill('7');
    await quantity(page).fill(` ${was} `);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
  });

  test('Discard changes closes a review with no write', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    fake.requests.length = 0;
    await quantity(page).fill('3');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700); // "Discard changes" waits 600 ms from when it shows (system_3 #12313).
    await page.locator('[data-test="unsent-discard"]').click();
    await expect(dialog(page)).toHaveCount(0);
    expect(writes(fake)).toEqual([]);
  });

  test('while a step\'s write runs, Esc and the ✕ neither close nor ask', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await generateButton(page).click();
    await expect(dialog(page)).toContainText('Invoice 1 / 3');
    fake.hold = true;
    await page.locator('[data-test="review-later"]').click();
    await expect.poll(() => fake.release !== undefined).toBe(true);
    await page.keyboard.press('Escape');
    await closeX(page).click({ force: true });
    await expect(dialog(page)).toBeVisible();
    await expect(ask(page)).toHaveCount(0);
    fake.hold = false;
    fake.release!();
    await expect(dialog(page)).toContainText('Invoice 2 / 3');
  });

  test('an issued invoice: closing does not ask; a typed Storno reason asks on Esc and Close; after the cancel it does not', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openIssued(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await openIssued(page);
    await page.locator('[data-test="invoice-cancel"]').click();
    const reason = dialog(page).getByLabel('Reason for the cancellation (Storno)');
    // The step open with no reason is nothing typed: Esc closes at once.
    await expect(reason).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await openIssued(page);
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="invoice-cancel"]').click();
    await reason.fill('Wrong client');
    await page.keyboard.press('Escape');
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await closeX(page).click();
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await dialog(page).locator('[data-test="editor-close"]').click();
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await page.goBack();
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await expect(reason).toHaveValue('Wrong client');
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="invoice-cancel-confirm"]').click();
    await expect(editor(page)).toHaveAttribute('data-status', 'cancelled');
    await closeX(page).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(writes(fake)).toEqual(['POST /invoices/1/cancel']);
  });
});

// system_3 #11753 (design spec; c60951, §3.159 Decision 4, operator c61550 on
// #9656, §3.119): the selection's four controls never run past the toolbar's
// box. When they cannot share one row, Set category takes its own full-width
// row and Remove, Create invoice and Generate invoice(s) sit under it on the
// right, the primary rightmost, no label on two lines. Twelve invented
// payments in one month, ticked with "Select all", then Remove armed.
test.describe('#11753 the ticked toolbar stays inside its box', () => {
  test.skip(({ isMobile }) => isMobile, 'viewport widths over 640px; a phone has its own bar');

  const twelve = (): Fake => ({ ...newFake(), payments: Array.from({ length: 12 }, (_, i) => payment(i + 1, `2026-10-${String(i + 1).padStart(2, '0')}`)) });
  const readings = (page: Page) => page.evaluate(() => {
    const bar = document.querySelector('[data-test="payments-panel"] .toolbar') as HTMLElement;
    const box = bar.getBoundingClientRect();
    const ctl = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y + window.scrollY), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), text: el.textContent!.trim() };
    };
    return {
      page: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      selectAllY: Math.round((document.querySelector('[data-test="select-all-shown"]') as HTMLElement).getBoundingClientRect().y + window.scrollY),
      toolbar: { scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth, left: Math.round(box.left), right: Math.round(box.right) },
      setCategory: ctl('.create__actions .set-category'),
      remove: ctl('[data-test="bulk-remove"]'),
      create: ctl('[data-test="create-invoice"]'),
      generate: ctl('[data-test="generate-selected"]'),
    };
  });
  const check = (r: Awaited<ReturnType<typeof readings>>, what: string) => {
    expect(r.page.scrollWidth, `${what}: the page does not scroll sideways`).toBe(r.page.clientWidth);
    expect(r.toolbar.scrollWidth, `${what}: the toolbar holds its controls`).toBe(r.toolbar.clientWidth);
    // One payment ticked draws no Create (#12286): only the drawn buttons.
    const buttons = [r.remove, r.create, r.generate].filter((b): b is NonNullable<typeof b> => b !== null);
    expect(r.generate!.right, `${what}: Generate is inside the toolbar's box`).toBeLessThanOrEqual(r.toolbar.right);
    for (const b of buttons) expect(b.x, `${what}: Generate is rightmost`).toBeLessThanOrEqual(r.generate!.x);
    // A wrapped label would double a button's height.
    expect(Math.max(...buttons.map((b) => b.h)) - Math.min(...buttons.map((b) => b.h)), `${what}: no label on two lines`).toBeLessThanOrEqual(1);
  };

  // 984 leaves the toolbar 720px, between the old 44rem and the at-rest row.
  for (const [width, sidebar] of [[700, 'hidden'], [768, 'open'], [984, 'open'], [1024, 'open'], [1152, 'open'], [1280, 'open'], [1440, 'open']] as const) {
    test(`at ${width} (sidebar ${sidebar}): unticked as before; one ticked, two ticked, twelve ticked, twelve with Remove armed`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openTransactions(page, twelve());
      const rest = await readings(page);
      await tick(page, 1);
      const one = await readings(page);
      await tick(page, 2);
      await expect(page.locator('[data-test="generate-pair-hint"]')).toBeVisible();
      const two = await readings(page);
      await page.locator('[data-test="select-all-shown"]').getByRole('checkbox').check();
      await expect(generateSelected(page)).toHaveText('Generate 12 invoices');
      const all = await readings(page);
      await page.locator('[data-test="bulk-remove"]').click();
      await expect(page.locator('[data-test="bulk-remove"]')).toHaveText('Remove 12 transactions');
      const armed = await readings(page);
      const form = (r: typeof one) => (Math.abs(r.setCategory!.y - r.generate!.y) <= 2 ? 'one row' : 'Set category above, buttons below');
      console.log(`#11753 at ${width}: ${JSON.stringify({ rest: { ...rest, form: form(rest) }, one: { ...one, form: form(one) }, two: { ...two, form: form(two) }, all: { ...all, form: form(all) }, armed: { ...armed, form: form(armed) } })}`);
      // Unticked, the toolbar takes the form the ticked one does (design
      // ruling c73081): one row from 67rem (1072px), two rows below, so it
      // never runs past its box either, and the first tick moves nothing.
      check(rest, `${width}, unticked`);
      const expected = rest.toolbar.clientWidth >= 1072 ? 'one row' : 'Set category above, buttons below';
      for (const [r, what] of [[rest, 'unticked'], [one, 'one ticked'], [two, 'two ticked'], [all, 'twelve ticked'], [armed, 'Remove armed']] as const) {
        expect(form(r), `${width}, ${what}: the form`).toBe(expected);
      }
      // The first tick does not move the toolbar's controls: the form is the
      // same, so Set category and Generate stay where they were.
      expect(one.setCategory!.y, `${width}: Set category stays put on the first tick`).toBe(rest.setCategory!.y);
      // Generate too, and the list under the toolbar, wherever the three
      // ticked buttons fit one line under Set category: one hint line is
      // kept for the at-rest hint, the empty line at one ticked and the pair
      // hint at two (design ruling c73141). At a 504px toolbar (768) they do
      // not fit: "Generate invoice" wraps to a row of its own, as on main,
      // and the list may move (accepted there).
      // One payment ticked draws Generate alone, with no Create (#12286).
      const fits = (r: typeof one) => r.remove!.w + (r.create ? r.create.w + 12 : 0) + r.generate!.w + 12 <= r.toolbar.clientWidth;
      if (width >= 1024) expect(fits(one) && fits(two), `${width}: the ticked buttons fit one line`).toBe(true);
      if (fits(one) && fits(two)) {
        expect(one.generate!.y, `${width}: Generate stays put on the first tick`).toBe(rest.generate!.y);
        expect(one.selectAllY, `${width}: "Select all" stays put on the first tick`).toBe(rest.selectAllY);
        expect(two.selectAllY, `${width}: "Select all" stays put on the second tick`).toBe(rest.selectAllY);
      }
      check(one, `${width}, one ticked`);
      check(two, `${width}, two ticked`);
      check(all, `${width}, twelve ticked`);
      check(armed, `${width}, twelve ticked, Remove armed`);
    });
  }
});

// system_3 #12258 (design ack c76261): an invoice holds one currency. With a
// euro and a dollar payment ticked, Create invoice ("As 1 invoice" on a phone)
// cannot act and its own line says why; Generate makes one draft per payment,
// so it stays enabled and makes two.
test.describe('#12258 a selection in two currencies', () => {
  const tickRow = (page: Page, id: number) => txnRow(page, id).getByRole('checkbox', { name: /^Select / }).check();
  const currencyCaption = (page: Page) => page.locator('[data-test="create-currency-hint"]');

  test('Create invoice is disabled with the reason; Generate stays enabled and makes two drafts', async ({ page, isMobile }) => {
    const fake = newFake();
    fake.payments.find((p) => p.id === 2)!.currency = 'USD';
    await openTransactions(page, fake);

    // One currency: no line, Create can act.
    await tickRow(page, 1);
    await tickRow(page, 3);
    await expect(createInvoice(page)).toBeEnabled();
    await expect(currencyCaption(page)).toHaveCount(0);
    await txnRow(page, 3).getByRole('checkbox', { name: /^Select / }).uncheck();

    await tickRow(page, 2);
    await expect(createInvoice(page)).toBeDisabled();
    await expect(currencyCaption(page)).toHaveText('The 2 selected are in different currencies (€ and US$), so they cannot go on one invoice.');
    await expect(createInvoice(page)).toHaveAttribute('aria-describedby', 'create-currency-hint');
    await expect(pairCaption(page)).toHaveCount(0);
    if (isMobile) {
      await expect(createInvoice(page)).toHaveText('As 1 invoice');
      await expect(generateSelected(page)).toHaveText('As 2 invoices');
    } else {
      await expect(generateSelected(page)).toHaveText('Generate 2 invoices');
      // The pair's "Create invoice puts all 2 on one" would contradict it.
      await expect(page.locator('[data-test="generate-pair-hint"]')).toHaveCount(0);
    }
    await expect(generateSelected(page)).toBeEnabled();
    await expect(generateSelected(page)).not.toHaveAttribute('aria-describedby', 'create-currency-hint');

    await generateSelected(page).click();
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/invoicing/invoices/generate', body: JSON.stringify({ payment_ids: [1, 2] }) });
    await expect(dialog(page)).toContainText('Invoice 1 / 2');
    expect(fake.invoices.filter((i) => i.status === 'draft')).toHaveLength(2);
  });
});

// --- #12263: a payment is on at most one draft, so Create invoice is held ---

/** Puts each group of payments on one draft of its own (ids from 7). */
function onDrafts(fake: Fake, ...groups: number[][]): Fake {
  groups.forEach((pids, i) => {
    const ps = pids.map((pid) => fake.payments.find((x) => x.id === pid)!);
    const inv = {
      id: 7 + i, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
      service_date_from: ps[0].paid_on, service_date_to: ps[ps.length - 1].paid_on, vat_rate_bp: 1900,
      total_cents: ps.reduce((t, p) => t + p.gross_cents, 0), currency: 'EUR', payment_ids: pids,
    };
    fake.invoices.push(inv);
    for (const p of ps) Object.assign(p, { on_invoice: true, invoice: { id: inv.id, status: 'draft', invoice_number: null } });
  });
  return fake;
}

/** The fake with the given payments on drafts of their own. */
const withDrafts = (...ids: number[]): Fake => onDrafts(newFake(), ...ids.map((id) => [id]));

const ONE_OF_THREE = "1 of the 3 selected is already on a draft. To put them on one invoice, delete that draft first: open it from that payment's “Draft” link.";

test.describe('#12263 Create invoice is held for a payment already on a draft', () => {
  test.skip(({ isMobile }) => isMobile, 'the desktop toolbar; the phone bar is the test below');

  test('one of three ticked is on a draft: Create is held, the line says the way, Generate still acts', async ({ page }) => {
    const fake = withDrafts(2);
    await openTransactions(page, fake);
    await expect(txnRow(page, 2).locator('[data-test="row-invoice"]')).toHaveText('Draft');
    for (const id of [1, 2, 3]) await tick(page, id);
    await expect(createInvoice(page)).toBeDisabled();
    await expect(pairCaption(page)).toHaveText(ONE_OF_THREE);
    await expect(createInvoice(page)).toHaveAttribute('aria-describedby', 'create-invoice-hint');
    // Generate still acts, and the draft's line is not its reason.
    await expect(generateSelected(page)).toBeEnabled();
    await expect(generateSelected(page)).toHaveText('Generate 3 invoices');
    await expect(generateSelected(page)).not.toHaveAttribute('aria-describedby', 'create-invoice-hint');
    await expect(page.locator('[data-test="generate-pair-hint"]')).toHaveCount(0);
    expect(writes(fake)).toEqual([]);

    // Unticked, Create acts again and the pair's line is back.
    await tickBox(page, 2).uncheck();
    await expect(createInvoice(page)).toBeEnabled();
    await expect(pairCaption(page)).toHaveCount(0);
    await expect(page.locator('[data-test="generate-pair-hint"]')).toHaveText('Generate makes one invoice per payment. Create invoice puts all 2 on one.');
  });

  test('one ticked payment on a draft, and two of three on drafts', async ({ page }) => {
    await openTransactions(page, withDrafts(1, 2));
    await tick(page, 2);
    // One payment: Generate alone, which opens its draft; nothing is held, so
    // no line (#12286, retiring #12263's one-payment desktop line).
    await expect(createInvoice(page)).toHaveCount(0);
    await expect(pairCaption(page)).toHaveCount(0);
    await expect(generateSelected(page)).toBeEnabled();
    await tick(page, 1);
    await tick(page, 3);
    await expect(pairCaption(page)).toHaveText(
      "2 of the 3 selected are already on drafts. To put them on one invoice, delete those drafts first: open each from its payment's “Draft” link.");
  });

  test('the noun follows the drafts: two payments on one draft, and all ticked on that one draft', async ({ page }) => {
    await openTransactions(page, onDrafts(newFake(), [2, 3]));
    for (const id of [1, 2, 3]) await tick(page, id);
    await expect(createInvoice(page)).toBeDisabled();
    await expect(pairCaption(page)).toHaveText(
      '2 of the 3 selected are already on a draft. To put them on one invoice, delete that draft first: open it from one of their “Draft” links.');
    await tickBox(page, 1).uncheck();
    await expect(pairCaption(page)).toHaveText('The 2 selected are already on one draft. Open it from its “Draft” link.');
    await expect(createInvoice(page)).toBeDisabled();
    await expect(generateSelected(page)).toBeEnabled();
  });

  test('a row that is not Paid work is the reason first; the draft line shows once that is resolved', async ({ page }) => {
    await openTransactions(page, withDrafts(2));
    for (const id of [1, 2, 5]) await tick(page, id);
    await expect(pairCaption(page)).toHaveText('1 of the 3 selected is not Paid work: Galerie Nord, €500.00. Deselect it to create or generate invoices.');
    await expect(generateSelected(page)).toBeDisabled();
    await expect(generateSelected(page)).toHaveAttribute('aria-describedby', 'create-invoice-hint');
    await tickBox(page, 5).uncheck();
    await expect(pairCaption(page)).toHaveText(
      "1 of the 2 selected is already on a draft. To put them on one invoice, delete that draft first: open it from that payment's “Draft” link.");
    await expect(generateSelected(page)).toBeEnabled();
  });

  // With #12258's currency hold too, one reason at a time: the draft's line
  // first, then the currency line once the draft's payment is unticked.
  test('a draft and two currencies: the draft line first, then the currency line', async ({ page }) => {
    const fake = withDrafts(2);
    fake.payments.find((p) => p.id === 3)!.currency = 'USD';
    await openTransactions(page, fake);
    for (const id of [1, 2, 3]) await tick(page, id);
    await expect(createInvoice(page)).toBeDisabled();
    await expect(pairCaption(page)).toHaveText(ONE_OF_THREE);
    await expect(page.locator('[data-test="create-currency-hint"]')).toHaveCount(0);
    await tickBox(page, 2).uncheck();
    await expect(createInvoice(page)).toBeDisabled();
    await expect(pairCaption(page)).toHaveCount(0);
    await expect(page.locator('[data-test="create-currency-hint"]')).toHaveText(
      'The 2 selected are in different currencies (€ and US$), so they cannot go on one invoice.',
    );
    await expect(createInvoice(page)).toHaveAttribute('aria-describedby', 'create-currency-hint');
    await expect(page.locator('[data-test="generate-pair-hint"]')).toHaveCount(0);
  });

  test('when the list lags the server, its refusal is shown and nothing opens', async ({ page }) => {
    const fake = newFake();
    await openTransactions(page, fake);
    await page.route(/\/api\/invoicing\/invoices$/, (route) => route.request().method() === 'POST'
      ? json(route, 422, { error: { code: 'payment_on_draft', message: 'payment M-2 is already on draft 7' } })
      : route.fallback());
    await tick(page, 1);
    await tick(page, 2);
    await createInvoice(page).click();
    await expect(page.locator('[data-test="create-error"]').first()).toHaveText('payment M-2 is already on draft 7');
    await expect(dialog(page)).toBeHidden();
  });
});

test.describe('#12263 on a phone, the draft line stands under "As 1 invoice"', () => {
  // The bar's shorter form (design_agent c76454 items 1-4), pinned at the
  // bar alone against a quarter of the screen, as #11371 measures it.
  const bar = (page: Page) => page.locator('[data-test="selection-bar"]');
  const barCaption = (page: Page) => bar(page).locator('[data-test="create-invoice-hint"]');
  const fits = async (page: Page, height: number, what: string) => {
    const h = (await bar(page).boundingBox())!.height;
    // Recorded, so a run reports the heights it measured (c76454).
    test.info().annotations.push({ type: 'bar-height', description: `${what}: ${Math.round(h)}px` });
    expect(h, `${what}: a quarter of the screen at most (§3.122 P6)`).toBeLessThanOrEqual(Math.floor(height / 4));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), what).toBe(true);
  };
  const describedOnlyByCaption = async (page: Page) => {
    await expect(createInvoice(page)).toHaveAttribute('aria-describedby', 'create-invoice-hint');
    await expect(generateSelected(page)).not.toHaveAttribute('aria-describedby', 'create-invoice-hint');
  };

  for (const [width, height] of [[390, 844], [360, 740]] as const) {
    test(`at ${width}×${height}: one of three on a draft, then Remove armed`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openTransactions(page, withDrafts(2));
      // One ticked: "As 1 invoice" is not drawn, so neither is its line;
      // Generate opens the waiting draft.
      await tick(page, 2);
      await expect(createInvoice(page)).toHaveCount(0);
      await expect(pairCaption(page)).toHaveCount(0);
      await expect(generateSelected(page)).toBeEnabled();

      for (const id of [1, 3]) await tick(page, id);
      await expect(createInvoice(page)).toHaveText('As 1 invoice');
      await expect(createInvoice(page)).toBeDisabled();
      await expect(barCaption(page)).toHaveText('1 of the 3 is on a draft. For 1 invoice, delete that draft from its “Draft” link.');
      await expect(generateSelected(page)).toHaveText('As 3 invoices');
      await expect(generateSelected(page)).toBeEnabled();
      await describedOnlyByCaption(page);
      await fits(page, height, 'three ticked, one on a draft');

      // Remove armed: its line shows alone, and the caption's reference goes.
      await page.locator('[data-test="bulk-remove"]').click();
      await expect(page.locator('[data-test="bulk-remove-consequence"]')).toHaveText('1 of them is also taken off its draft invoice. Restore puts it back.');
      await expect(pairCaption(page)).toHaveCount(0);
      await expect(createInvoice(page)).not.toHaveAttribute('aria-describedby', 'create-invoice-hint');
      await fits(page, height, 'three ticked, one on a draft, Remove armed');
      // Disarmed by a change of selection, the caption is back.
      await page.waitForTimeout(700); // a press within 600 ms of arming is not taken anywhere (system_3 #12313)
      await tickBox(page, 3).uncheck();
      await expect(barCaption(page)).toHaveText('1 of the 2 is on a draft. For 1 invoice, delete that draft from its “Draft” link.');
    });

    test(`at ${width}×${height}: eleven of twelve on drafts, and two on one draft`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const fake = newFake();
      for (let i = 21; i <= 29; i += 1) fake.payments.push(payment(i, `2026-10-${String(i - 10).padStart(2, '0')}`));
      const ids = [1, 2, 3, 21, 22, 23, 24, 25, 26, 27, 28, 29];
      onDrafts(fake, ...ids.slice(1).map((id) => [id]));
      await openTransactions(page, fake);
      for (const id of ids) await tick(page, id);
      await expect(barCaption(page)).toHaveText('11 of the 12 are on drafts. For 1 invoice, delete those drafts from their “Draft” links.');
      await describedOnlyByCaption(page);
      await fits(page, height, 'twelve ticked, eleven on drafts');
    });

    test(`at ${width}×${height}: two of three on one draft, and all ticked on it`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openTransactions(page, onDrafts(newFake(), [2, 3]));
      for (const id of [1, 2, 3]) await tick(page, id);
      await expect(barCaption(page)).toHaveText('2 of the 3 are on a draft. For 1 invoice, delete that draft from its “Draft” link.');
      await fits(page, height, 'two of three on one draft');
      await tickBox(page, 1).uncheck();
      await expect(barCaption(page)).toHaveText('The 2 selected are already on one draft. Open it from its “Draft” link.');
      await fits(page, height, 'all ticked on one draft');
    });
  }
});

// system_3 #12279: on a phone the filters set once wait behind "More filters",
// and a selection says so where ze ticks. Design recommendations c80911.
// The first card's top with "All months" at 390×844: 734 before on the
// served build's data, 625 measured after on an e2e fake. 640, not the task's
// 600, by design_agent's ruling c80962: 600 was set for an order the review
// addendum withdrew (Generate stays first), and 640 leaves room for fonts
// and wrapping without hiding a lost control (44px or more).
const FIRST_CARD_TOP_MAX = 640;

test.describe('#12279 Invoices on a phone: the first screen and the selection', () => {
  const issuedNovember = (id: number, num: string, client = 'Galerie Nord') => ({
    ...issuedSeptember(), id, client_name: client, invoice_number: num, number: Number(num.slice(5)),
    issue_date: '2026-11-10T00:00:00Z', service_date_from: '2026-10-08T00:00:00Z', service_date_to: '2026-10-08T00:00:00Z', payment_ids: [],
  });
  const withIssued = () => {
    const fake = newFake();
    fake.invoices.push(issuedNovember(11, '2026-002'), issuedNovember(12, '2026-003', 'Studio Weiss'), issuedNovember(13, '2026-004'));
    return fake;
  };
  const door = (page: Page) => page.locator('[data-test="more-filters-summary"]');
  const namesLine = (page: Page) => page.locator('[data-test="more-filters-set"]');
  const pageTop = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => el.getBoundingClientRect().top + window.scrollY);

  test('at 390×844 Status and the dates wait behind a closed "More filters", and an invoice starts on the first screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, withIssued());
    await chooseMonth(page, 'All months');
    await expect(door(page)).toHaveText('More filters');
    await expect(page.getByRole('combobox', { name: 'Status' })).toBeHidden();
    await expect(page.locator('[data-test="filter-from"]')).toBeHidden();
    await expect(page.locator('[data-test="filter-search"]')).toBeVisible();
    await expect(namesLine(page)).toHaveCount(0);
    expect(await pageTop(page, '[data-test="invoice-row"]'), 'the first invoice card starts on the first screen').toBeLessThan(FIRST_CARD_TOP_MAX);
  });

  test('the door counts what it holds, each date as one, and names them while closed', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let lastRead: string | null = null;
    page.on('request', (r) => { if (r.method() === 'GET' && /\/api\/invoicing\/invoices(\?|$)/.test(r.url())) lastRead = r.url(); });
    const fake = withIssued();
    fake.invoices.push(draftInvoice(21, '2026-10-20'));
    await open(page, fake);
    await chooseMonth(page, 'All months');
    // Counted in the DOM, not on screen: an older month's fold may be shut.
    const draftRows = page.locator('[data-test="invoice-row"]').filter({ hasText: 'Draft' });
    await expect(draftRows).not.toHaveCount(0);
    await door(page).click();
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Issued', exact: true }).click();
    await expect(door(page)).toHaveText('More filters · 1 set');
    await page.locator('[data-test="filter-from"]').fill('2026-11-01');
    await expect(door(page)).toHaveText('More filters · 2 set');
    // Open, the controls say it; the line would repeat them.
    await expect(namesLine(page)).toHaveCount(0);
    await door(page).click();
    await expect(page.getByRole('combobox', { name: 'Status' })).toBeHidden();
    await expect(namesLine(page)).toHaveText('Status: Issued · Issued from 1 Nov 2026');
    // Closed, the filters still filter: the last read sent both, and the
    // draft is gone from the list. (This file's fake filters by status and
    // search, not by date, so the date is read off the request.)
    expect(new URL(lastRead!).searchParams.get('status')).toBe('issued');
    expect(new URL(lastRead!).searchParams.get('issued_from')).toBe('2026-11-01');
    await expect(draftRows).toHaveCount(0);
    await expect(page.locator('[data-test="invoice-row"]')).not.toHaveCount(0);
    await door(page).click();
    await expect(namesLine(page)).toHaveCount(0);
  });

  test('from 640px up there is no door: the filter row is as before', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a desktop width on a desktop browser');
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, withIssued());
    await expect(door(page)).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Status' })).toBeVisible();
    await expect(page.locator('[data-test="filter-from"]')).toBeVisible();
    await expect(namesLine(page)).toHaveCount(0);
  });

  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    test(`at ${width} a selection says so beside Select all, and Go to Export lands on the one-PDF button`, async ({ page, isMobile }) => {
      test.skip(isMobile && width > 640, 'a desktop width on a desktop browser');
      await page.setViewportSize({ width, height });
      await open(page, withIssued());
      await chooseMonth(page, 'All months');
      const line = page.locator('[data-test="selected-line"]');
      await expect(line).toHaveCount(0);
      for (const n of ['2026-002', '2026-003', '2026-004']) await page.getByRole('checkbox', { name: `Select invoice ${n}` }).check();
      await expect(page.locator('[data-test="selected-count"]')).toHaveText('3 selected for one PDF');
      // Inside the Select all row, and the count and its link on one line.
      await expect(page.locator('[data-test="select-all-shown"] [data-test="selected-line"]')).toHaveCount(1);
      const count = (await page.locator('[data-test="selected-count"]').boundingBox())!;
      const go = (await page.locator('[data-test="go-to-export"]').boundingBox())!;
      expect(Math.abs(count.y + count.height / 2 - (go.y + go.height / 2)), 'the count and its link share a line').toBeLessThan(8);
      await page.locator('[data-test="go-to-export"]').click();
      await expect(page.locator('[data-test="download-merged"]')).toBeFocused();
      // Export is in view: its heading below the phone bar, the button on
      // screen. (This page is short, so the heading cannot reach the top.)
      const heading = (await page.locator('#export-heading').boundingBox())!;
      const merged = (await page.locator('[data-test="download-merged"]').boundingBox())!;
      expect(heading.y, 'Export\'s heading is in view, below the phone bar').toBeGreaterThanOrEqual(width < 768 ? 58 : 0);
      expect(merged.y + merged.height, 'the one-PDF button is on screen').toBeLessThanOrEqual(height);
      // Select all counts every issued row shown, and clearing it takes the
      // line away. (How many are shown depends on which month folds are open.)
      const selectAll = page.getByRole('checkbox', { name: /^Select all/ });
      const shown = Number(/Select all (\d+) issued shown/.exec(await page.locator('[data-test="select-all-shown"]').innerText())![1]);
      await selectAll.check();
      await expect(page.locator('[data-test="selected-count"]')).toHaveText(`${shown} selected for one PDF`);
      await selectAll.uncheck();
      await expect(line).toHaveCount(0);
    });

    test(`at ${width} the three Export buttons are one width, ticked or not`, async ({ page, isMobile }) => {
      test.skip(isMobile && width > 640, 'a desktop width on a desktop browser');
      await page.setViewportSize({ width, height });
      await open(page, withIssued());
      await chooseMonth(page, 'All months');
      const widths = () => page.evaluate(() => ['export-all-csv', 'export-zip', 'download-merged']
        .map((t) => Math.round(document.querySelector(`[data-test="${t}"]`)!.getBoundingClientRect().width)));
      expect(new Set(await widths()).size, `nothing ticked: ${await widths()}`).toBe(1);
      await page.getByRole('checkbox', { name: 'Select invoice 2026-002' }).check();
      await expect(page.locator('[data-test="download-merged"]')).toBeEnabled();
      expect(new Set(await widths()).size, `one ticked: ${await widths()}`).toBe(1);
    });
  }
});

// system_3 #12313 (§3.173 Decisions 6 and 7): a double tap, two real presses
// at one point 120 ms apart, does no more than its first press would.
for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`#12313 at ${size.width}: the review under a double tap`, () => {
    test.use({ viewport: size });

    test('a double tap on Accept issues one invoice and does not press the next draft\'s Accept', async ({ page }) => {
      const fake = newFake();
      await open(page, fake);
      await generateButton(page).click();
      await expect(dialog(page)).toContainText('Invoice 1 / 3');
      fake.requests.length = 0;
      expect(await pressTwice(page, page.locator('[data-test="review-accept"]'))).toBeLessThan(600);
      await expect(dialog(page)).toContainText('Invoice 2 / 3');
      await page.waitForTimeout(300);
      expect(writes(fake)).toEqual(['PUT /invoices/10', 'POST /invoices/10/issue']);
      expect(fake.next).toBe(3);
      expect(fake.invoices.find((i) => i.id === 11)).toMatchObject({ status: 'draft' });
    });

    test('a double tap on "Accept with this difference" arms it and issues nothing', async ({ page }) => {
      const fake = newFake();
      await open(page, fake);
      await generateButton(page).click();
      await expect(dialog(page)).toContainText('Invoice 1 / 3');
      await page.getByRole('textbox', { name: 'Quantity, line 1' }).fill('2');
      // The difference shows when the field is left, not while ze types.
      await page.keyboard.press('Tab');
      const accept = page.locator('[data-test="review-accept"]');
      await expect(accept).toHaveText('Accept with this difference');
      fake.requests.length = 0;
      // At 1440 "Issue now" is narrower, and the second press lands on Later:
      // it is not taken there either.
      expect(await pressTwice(page, accept)).toBeLessThan(600);
      await page.waitForTimeout(300);
      await expect(accept).toHaveText('Issue now');
      expect(writes(fake)).toEqual([]);
      await expect(dialog(page)).toContainText('Invoice 1 / 3');
      await pastDeaf(page);
      await accept.click();
      await expect(dialog(page)).toContainText('Invoice 2 / 3');
      expect(writes(fake).filter((w) => w.endsWith('/issue'))).toEqual(['POST /invoices/10/issue']);
    });
  });
}

// system_3 #12320: what is on screen belongs to what was asked for last. Each
// case holds one answer back and releases it after a newer read.
test.describe('#12320 a late answer is dropped', () => {
  const held = () => {
    let release!: () => void;
    const promise = new Promise<void>((r) => (release = r));
    return { promise, release };
  };
  const rowOf = (page: Page, number: string) =>
    page.locator('[data-test="invoice-row"]', { hasText: number }).first().getByText('Galerie Nord');

  test('a review opened after another invoice starts in its loading state, with no button of that invoice', async ({ page }) => {
    const fake = newFake();
    const draft = held();
    // The month's first draft is invoice 10.
    fake.holdDetail = { 10: draft.promise };
    await open(page, fake);
    await chooseMonth(page, 'September 2026');
    await rowOf(page, '2026-001').click();
    await expect(page.locator('[data-test="invoice-cancel"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await chooseMonth(page, 'October 2026');
    await generateButton(page).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText('Loading');
    await expect(dialog(page)).not.toContainText('2026-001');
    await expect(page.locator('[data-test="invoice-cancel"]')).toHaveCount(0);
    // The review's own not-loaded footer: Close, and Next, which passes over
    // a draft that does not arrive. Nothing of invoice 2026-001.
    await expect(dialog(page).getByRole('button')).toHaveText(['✕', 'Close', 'Next']);

    draft.release();
    await expect(dialog(page)).toContainText('Invoice 1 / 3 · Galerie Nord');
    await expect(description(page)).toHaveValue('Work 1');
  });

  test('a slower answer to an earlier search does not replace the newer one', async ({ page }) => {
    const fake = newFake();
    const october = (id: number, name: string) => ({
      ...issuedSeptember(), id, client_name: name, invoice_number: `2026-0${id}`, number: id, payment_ids: [],
      issue_date: '2026-10-25T00:00:00Z', service_date_from: '2026-10-05T00:00:00Z', service_date_to: '2026-10-05T00:00:00Z',
    });
    fake.invoices.push(october(21, 'Anna Muster'), october(22, 'Hans Berger'));
    const first = held();
    fake.holdSearch = { an: first.promise };
    await open(page, fake);
    const rows = page.locator('[data-test="invoice-row"]');
    await expect(rows).toHaveCount(2);
    const box = page.getByRole('searchbox', { name: 'Search by client name' });
    const answeredFor = (q: string) => page.waitForResponse((r) => new URL(r.url()).pathname === '/api/invoicing/invoices' && new URL(r.url()).searchParams.get('q') === q);

    const sentAn = page.waitForRequest((r) => new URL(r.url()).searchParams.get('q') === 'an');
    await box.fill('an');
    await sentAn;
    const anna = answeredFor('anna');
    await box.fill('anna');
    await anna;
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Anna Muster');

    const late = answeredFor('an');
    first.release();
    await late;
    await page.waitForTimeout(300);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Anna Muster');
  });

  test("a late PDF of one invoice is not shown as another's preview", async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'a phone shows no preview');
    const fake = newFake();
    fake.servePdf = true;
    fake.invoices.push({ ...issuedSeptember(), id: 2, invoice_number: '2026-002', number: 2, payment_ids: [] });
    const late = held();
    fake.holdPdf = { 1: late.promise };
    await open(page, fake);
    await chooseMonth(page, 'September 2026');
    await rowOf(page, '2026-001').click();
    await expect(page.locator('[data-test="invoice-cancel"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await rowOf(page, '2026-002').click();
    const preview = page.locator('[data-test="invoice-pdf-preview"]');
    await expect(preview).toHaveAttribute('title', 'PDF of invoice 2026-002');
    const shown = () => preview.evaluate((el: HTMLIFrameElement) => fetch(el.src).then((r) => r.text()));
    await expect.poll(shown).toBe('%PDF-1.4 invoice 2');

    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/invoicing/invoices/1/pdf');
    late.release();
    await answered;
    await page.waitForTimeout(300);
    await expect.poll(shown).toBe('%PDF-1.4 invoice 2');
  });
});
