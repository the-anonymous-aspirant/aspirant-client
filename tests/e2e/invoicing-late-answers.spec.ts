import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';

/** Invoices app (system_3 #13701): an answer that comes back after something
 *  newer was asked for, or after its dialog closed, changes nothing. Each case
 *  holds one read, makes it stale, then lets it answer. Every call is answered
 *  by an in-memory fake; a catch-all /api/ → 404 is registered FIRST so
 *  nothing reaches the live server. Invented records. */

type Json = Record<string, any>;

interface Step {
  status?: number;
  // A body in place of the fake's own answer.
  body?: Json;
  // Held until opened. The answer is read when the request arrives, as a
  // server would, and only its arrival waits.
  gate?: Promise<void>;
}

interface Fake {
  payments: Json[];
  expenses: Json[];
  invoices: Json[];
  categories: Json[];
  clients: Json[];
  payers: Json[];
  // How many payments a PayPal import stores, and the payments out it offers.
  imported: number;
  expenseCandidates: Json[];
  // The files an N26 parse reads.
  n26Files: Json[];
  // The profile's count of drafts, and the stored logo.
  drafts: number;
  logo: Buffer | null;
  nextId: number;
  requests: Array<{ method: string; path: string; body: string }>;
  // The next requests of "METHOD path?query", one step each.
  steps: Record<string, Step[]>;
  // Every GET of this path and query is held behind its own gate while set;
  // the gates are kept here so a test can open them.
  holdAll: Record<string, Array<{ open: () => void; status: number }> | undefined>;
}

const pay = (over: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: '',
  client_id: null, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, ...over,
});

const spend = (over: Json): Json => ({
  currency: 'EUR', client_id: null, reference: '', payee: '', note: '', removed_at: null, created_at: '2026-10-01T09:00:00Z', ...over,
});

const cat = (id: number, name: string, over: Json = {}): Json => ({
  id, name, counts_as: 'other', builtin: false, removed_at: null, created_at: '2026-10-01T09:00:00Z', ...over,
});

// Zir expenses, one with zir own category "Studio snacks", and the category
// list as the server gives it: three starters, "Studio snacks", Private last.
function withExpenses(fake: Fake): Fake {
  fake.expenses = [
    spend({ id: 21, transaction_id: 'M-hand-e', source: 'manual', entry: 'manual', paid_on: '2026-10-20T00:00:00Z', payee: 'Kiosk Beispiel', note: 'Biscuits', category: 'Studio snacks', amount_cents: 650 }),
    spend({ id: 22, transaction_id: 'N26-imp-e', source: 'n26', entry: 'import', paid_on: '2026-10-18T00:00:00Z', reference: 'Bahn Beispiel', category: 'travel', amount_cents: 4200 }),
  ];
  fake.categories = [
    cat(1, 'materials and supplies', { builtin: true, counts_as: 'materials and supplies' }),
    cat(2, 'other', { builtin: true }),
    cat(3, 'travel', { builtin: true, counts_as: 'travel' }),
    cat(10, 'Studio snacks'),
    cat(9, 'Private', { builtin: true, counts_as: 'Private' }),
  ];
  return fake;
}

// A 1×1 PNG, invented.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

const issuedInvoice: Json = {
  id: 1, status: 'issued', client_id: 1, client_name: 'Galerie Nord', invoice_number: '2026-001', number: '2026-001', issue_date: '2026-09-02T00:00:00Z',
  service_date_from: '2026-08-20T00:00:00Z', service_date_to: '2026-08-20T00:00:00Z', vat_rate_bp: 0, total_cents: 12000, currency: 'EUR', payment_ids: [4],
};

function newFake(): Fake {
  return {
    payments: [
      pay({
        id: 5, transaction_id: 'PP-P5', source: 'paypal', entry: 'import', paid_on: '2026-10-20T00:00:00Z', created_at: '2026-10-21T09:00:00Z',
        sender_name: 'Atelier Esempio', note: 'Poster series', category: 'paid_work', client_id: 1, gross_cents: 30000,
      }),
      pay({
        id: 4, transaction_id: 'PP-P4', source: 'paypal', entry: 'import', paid_on: '2026-08-20T00:00:00Z', created_at: '2026-08-21T09:00:00Z',
        sender_name: 'Atelier Esempio', note: 'Flyer', category: 'paid_work', client_id: 1, gross_cents: 12000,
        on_invoice: true, on_issued_invoice: true, invoice: { id: 1, status: 'issued', invoice_number: '2026-001' },
      }),
    ],
    expenses: [],
    invoices: [{ ...issuedInvoice }],
    categories: [],
    clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin' }],
    payers: [],
    imported: 0,
    expenseCandidates: [],
    n26Files: [],
    drafts: 0,
    logo: null,
    nextId: 10,
    requests: [],
    steps: {},
    holdAll: {},
  };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const failBody = { error: { code: 'internal', message: 'the server did not answer' } };

function gate(): { p: Promise<void>; open: () => void } {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

function detailOf(fake: Fake, inv: Json): Json {
  const payments = fake.payments.filter((p) => inv.payment_ids.includes(p.id));
  return {
    invoice: inv,
    line_items: payments.map((p, i) => ({ id: inv.id * 100 + i, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents })),
    payments,
    warnings: [],
    client_name: inv.client_name,
    restorable_payment_ids: inv.restorable || [],
  };
}

// The fake's own answer to a request: [status, body].
function answer(fake: Fake, method: string, path: string, url: URL, body: string): [number, Json] {
  if (path === '/invoicing/profile' && method === 'GET') return [200, { saved: true, has_logo: !!fake.logo, draft_count: fake.drafts, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 2 } }];
  if (path === '/invoicing/profile' && method === 'PUT') return [200, { profile: JSON.parse(body || '{}'), saved: true }];
  if (path === '/invoicing/profile/logo' && method === 'PUT') {
    fake.logo = PNG;
    return [200, { logo: { sha256: 'x', width: 1, height: 1 }, saved: true }];
  }
  if (path === '/invoicing/profile/logo' && method === 'GET' && !fake.logo) return [404, { error: { code: 'not_found', message: 'No logo is set' } }];
  if (path === '/invoicing/clients' && method === 'GET') return [200, { clients: fake.clients }];
  if (path === '/invoicing/clients' && method === 'POST') {
    // A new client takes zir payments off the payer offer.
    const c = { id: 100 + fake.clients.length, address: '', ...JSON.parse(body || '{}') };
    fake.clients.push(c);
    fake.payers = fake.payers.filter((p) => p.tidied_name !== c.name);
    return [201, { client: c }];
  }
  const removed = url.searchParams.get('removed') === 'true';
  if (path === '/invoicing/payments' && method === 'GET') return [200, { payments: fake.payments.filter((p) => !!p.removed_at === removed) }];
  if (path === '/invoicing/expenses' && method === 'GET') return [200, { expenses: fake.expenses.filter((e) => !!e.removed_at === removed) }];
  const restore = path.match(/^\/invoicing\/(payments|expenses)\/restore$/);
  if (restore && method === 'POST') {
    const ids: number[] = JSON.parse(body || '{}').ids || [];
    for (const r of restore[1] === 'payments' ? fake.payments : fake.expenses) if (ids.includes(r.id)) r.removed_at = null;
    return [200, { action: 'restore', ids }];
  }
  if (path === '/invoicing/payers/candidates' && method === 'GET') return [200, { payers: fake.payers, left_out: { paypal_to_n26: 0, other_category: 0, no_name: 0 } }];
  if (path === '/invoicing/payments/import' && method === 'POST') {
    const imported = fake.imported;
    return [200, { summary: { rows_read: 3, imported, duplicates: 3 - imported, skipped: 0, skipped_reasons: {}, format: 'csv' }, expense_candidates: fake.expenseCandidates }];
  }
  if (path === '/invoicing/payments/import-n26/parse' && method === 'POST') return [200, { files: fake.n26Files }];
  if (path === '/invoicing/audit-events') return [200, { events: [] }];
  if (path === '/invoicing/expense-categories' && method === 'GET') return [200, { categories: fake.categories }];
  const catAction = path.match(/^\/invoicing\/expense-categories\/(\d+)\/(remove|restore)$/);
  if (catAction && method === 'POST') {
    const c = fake.categories.find((x) => x.id === Number(catAction[1]));
    if (!c) return [404, { error: { code: 'not_found', message: 'no such category' } }];
    c.removed_at = catAction[2] === 'remove' ? '2026-11-15T10:00:00Z' : null;
    return [200, { category: { ...c } }];
  }
  if (path === '/invoicing/book/selection') return [200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] }];
  if (path === '/invoicing/validation') return [200, { ok: true, violations: [], warnings: [] }];
  if (path === '/invoicing/invoices' && method === 'GET') {
    const status = url.searchParams.get('status');
    return [200, { invoices: fake.invoices.filter((i) => !status || i.status === status) }];
  }
  if (path === '/invoicing/invoices/generate' && method === 'POST') {
    const { month } = JSON.parse(body || '{}');
    const out: Json = { invoices: [], skipped: [] };
    for (const p of fake.payments) {
      if (p.category !== 'paid_work' || !String(p.paid_on).startsWith(month) || p.invoice) continue;
      const inv = {
        id: fake.nextId++, status: 'draft', client_id: p.client_id, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
        service_date_from: p.paid_on, service_date_to: p.paid_on, vat_rate_bp: 0, total_cents: p.gross_cents, currency: 'EUR', payment_ids: [p.id],
      };
      fake.invoices.push(inv);
      p.invoice = { id: inv.id, status: 'draft', invoice_number: null };
      p.on_invoice = true;
      out.invoices.push(detailOf(fake, inv));
    }
    return [201, out];
  }
  const invoice = path.match(/^\/invoicing\/invoices\/(\d+)$/);
  if (invoice && method === 'GET') {
    const inv = fake.invoices.find((i) => i.id === Number(invoice[1]));
    return inv ? [200, detailOf(fake, inv)] : [404, { error: { code: 'not_found', message: 'Invoice not found' } }];
  }
  return [404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } }];
}

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path: path + url.search, body: req.postData() || '' });
    if (path === '/invoicing/profile/logo' && method === 'GET' && fake.logo) {
      // Read now, as the server would; a step may hold or replace it.
      const logo = fake.logo;
      const step = fake.steps[`GET ${path}`]?.shift();
      if (step?.gate) await step.gate;
      if (step && (step.status ?? 200) !== 200) return json(route, step.status!, { error: { code: 'not_found', message: 'No logo is set' } });
      return route.fulfill({ status: 200, contentType: 'image/png', body: logo });
    }
    if (path === '/invoicing/export/invoices.csv') {
      return route.fulfill({ status: 200, contentType: 'text/csv', body: '﻿Rechnungsnummer;Status\n2026-001;issued\n' });
    }
    const key = `${method} ${path}${url.search}`;
    // Copied now: a later write must not change an answer already read.
    const [status, read] = answer(fake, method, path, url, req.postData() || '');
    const body: Json = JSON.parse(JSON.stringify(read));
    const step = fake.steps[key]?.shift();
    if (step) {
      if (step.gate) await step.gate;
      const s = step.status ?? 200;
      return json(route, s, step.body ?? (s === 200 ? body : failBody));
    }
    const held = fake.holdAll[key];
    if (held) {
      const g = gate();
      const entry = { open: g.open, status: 200 };
      held.push(entry);
      await g.p;
      return json(route, entry.status, entry.status === 200 ? body : failBody);
    }
    return json(route, status, body);
  });
}

async function open(page: Page, fake: Fake): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const T = (page: Page, k: string) => page.locator(`[data-test="${k}"]`);
const sent = (fake: Fake, method: string, path: RegExp) => fake.requests.filter((r) => r.method === method && path.test(r.path));
const expenseRow = (page: Page, txn: string) => page.locator(`[data-test="expense-row"][data-txn="${txn}"]`);
const narrowOf = (page: Page) => page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);

async function openEdit(page: Page, txn: string): Promise<Locator> {
  if (await narrowOf(page)) await expenseRow(page, txn).locator('[data-test="row-who"]').click();
  else await expenseRow(page, txn).locator('[data-test="expense-edit"]').click();
  const dialog = page.getByRole('dialog', { name: 'Edit expense' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openPaymentEdit(page: Page, txn: string): Promise<Locator> {
  const row = page.locator(`[data-test="payment-row"][data-txn="${txn}"]`);
  if (await narrowOf(page)) await row.locator('[data-test="row-who"]').click();
  else await row.locator('[data-test="payment-edit"]').click();
  const dialog = page.getByRole('dialog', { name: 'Edit payment', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

// The category select's trigger, and the Remove or Restore under it.
const categoryField = (dialog: Locator) => dialog.locator('[data-test="expense-category"]');
const categoryAction = (dialog: Locator) => dialog.locator('[data-test="expense-category-action"]');
// Edit client: the row's Edit on desktop, a tap on the card below 640px.
async function openClientEdit(page: Page, id: number): Promise<void> {
  const row = page.locator(`[data-test="client-row"][data-client-id="${id}"]`);
  await expect(row).toBeVisible();
  const button = row.locator(`[data-test="client-edit-${id}"]`);
  if (await button.count()) await button.click();
  else await row.locator('strong').first().click();
  await expect(T(page, 'client-form')).toBeVisible();
}
const optionTexts = async (page: Page) => (await page.getByRole('option').allInnerTexts()).map((t) => t.trim());

test.describe('#13701 a late answer changes nothing', () => {
  test('the export check: a clean answer for a screen already closed starts no download', async ({ page }) => {
    const fake = newFake();
    const late = gate();
    fake.steps['GET /invoicing/validation'] = [{ gate: late.p }];
    await open(page, fake);
    await tab(page, 'Invoices').click();
    await expect(T(page, 'export-all-csv')).toBeEnabled();

    await T(page, 'export-all-csv').click();
    await expect(T(page, 'validation-screen')).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/validation$/).length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(T(page, 'validation-screen')).toHaveCount(0);
    late.open();

    // A second export, answered at once, downloads its one file: the
    // closed screen's clean answer added none of its own.
    const download = page.waitForEvent('download');
    await T(page, 'export-all-csv').click();
    await expect(T(page, 'validation-ok')).toBeVisible();
    await download;
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/validation$/).length).toBe(2);
    expect(sent(fake, 'GET', /^\/invoicing\/export\/invoices\.csv/).length).toBe(1);
  });

  test('the chart: a read older than the newest answer does not take its place', async ({ page }) => {
    const fake = newFake();
    // The tab's first reads of the whole list are held. The chart is a child
    // of the tab, so it is mounted, and reads, first; the tab's rows and
    // counts are let through (Generate waits for them), and the chart's read
    // stays held while Generate refreshes the page.
    // They are read with no invoice issued yet; one is issued before the
    // newer reads, so the held chart read is older than what they show.
    fake.invoices = [];
    const first: Array<{ open: () => void; status: number }> = [];
    fake.holdAll['GET /invoicing/invoices'] = first;
    await open(page, fake);
    await tab(page, 'Invoices').click();
    await expect.poll(() => first.length).toBe(3);
    fake.holdAll['GET /invoicing/invoices'] = undefined;
    fake.invoices = [{ ...issuedInvoice }];
    first[1].open();
    first[2].open();
    await expect(T(page, 'invoices-chart-loading')).toBeVisible();

    await T(page, 'generate-invoices').click();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/invoices$/).length).toBe(6);
    await expect(T(page, 'stat-invoices')).toBeVisible();

    first[0].open();
    await page.waitForTimeout(500);
    await expect(T(page, 'invoices-chart-empty')).toHaveCount(0);
    await expect(T(page, 'stat-invoices')).toBeVisible();
  });
  test('the removed view: an older read does not put back a row a Restore took out', async ({ page }) => {
    const fake = newFake();
    const REMOVED = '2026-11-10T10:00:00Z';
    fake.payments.push(
      pay({ id: 7, transaction_id: 'PP-r7', source: 'paypal', entry: 'import', paid_on: '2026-10-02T00:00:00Z', sender_name: 'Bruno Esempio', note: 'Print', category: 'paid_work', gross_cents: 2000, removed_at: REMOVED }),
      pay({ id: 8, transaction_id: 'PP-r8', source: 'paypal', entry: 'import', paid_on: '2026-10-03T00:00:00Z', sender_name: 'Carla Esempio', note: 'Card', category: 'gift', gross_cents: 1500, removed_at: REMOVED }),
    );
    await open(page, fake);
    await T(page, 'removed-show').click();
    const view = T(page, 'removed-view');
    const removedRow = (txn: string) => view.locator(`[data-test="removed-payment-row"][data-txn="${txn}"]`);
    await expect(removedRow('PP-r7')).toBeVisible();

    // Restoring PP-r8 rereads the removed rows; those reads are held. They
    // were read while PP-r7 was still removed.
    const held: Array<{ open: () => void; status: number }> = [];
    fake.holdAll['GET /invoicing/payments?removed=true'] = held;
    await removedRow('PP-r8').locator('[data-test="removed-select"]').click();
    await T(page, 'removed-restore').click();
    await expect(removedRow('PP-r8')).toHaveCount(0);
    await expect.poll(() => held.length).toBe(2);
    fake.holdAll['GET /invoicing/payments?removed=true'] = undefined;

    // Then PP-r7 is restored too, and its own rereads answer: nothing is
    // removed. Back to the list, which has both again. (While the view is
    // open its "Restored" lines stand for those rows, so the late answer is
    // let in only once it has closed.)
    const reads = sent(fake, 'GET', /^\/invoicing\/payments\?removed=true$/).length;
    await removedRow('PP-r7').locator('[data-test="removed-select"]').click();
    await T(page, 'removed-restore').click();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/payments\?removed=true$/).length).toBe(reads + 2);
    await expect(view.locator('[data-test="removed-payment-row"]')).toHaveCount(0);
    await view.locator('[data-test="removed-back"]').click();
    await expect(page.locator('[data-test="payment-row"][data-txn="PP-r7"]')).toBeVisible();
    await expect(T(page, 'removed-show')).toHaveCount(0);

    for (const h of held) h.open();
    await page.waitForTimeout(500);
    await expect(T(page, 'removed-show')).toHaveCount(0);
  });

  test('the payer offer: a read for an earlier import offers nothing under a newer one', async ({ page }) => {
    const fake = newFake();
    fake.imported = 3;
    fake.payers = [{
      key: 'name:luca beispiel', payer: 'LUCA BEISPIEL', tidied_name: 'Luca Beispiel', payment_ids: [21, 22, 23], payment_count: 3,
      totals: [{ currency: 'EUR', cents: 105000 }], first_paid_on: '2026-08-12', last_paid_on: '2026-10-03',
    }];
    const late = gate();
    fake.steps['GET /invoicing/payers/candidates'] = [{ gate: late.p }];
    await open(page, fake);
    const csv = [{ name: 'paypal.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n') }];
    await T(page, 'payments-file').setInputFiles(csv);
    await expect(T(page, 'import-summary')).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/payers\/candidates$/).length).toBe(1);

    // A second import stores nothing new: it offers no payers.
    fake.imported = 0;
    await T(page, 'payments-file').setInputFiles(csv);
    await expect.poll(() => sent(fake, 'POST', /^\/invoicing\/payments\/import$/).length).toBe(2);
    await expect(T(page, 'import-summary')).toBeVisible();

    late.open();
    await page.waitForTimeout(500);
    await expect(T(page, 'payers-clause')).toHaveCount(0);
    await expect(T(page, 'payers-open')).toHaveCount(0);
  });
  test('Transactions categories: a read older than a Remove does not offer the category again', async ({ page }) => {
    const fake = withExpenses(newFake());
    await open(page, fake);
    let dialog = await openEdit(page, 'M-hand-e');
    await expect(categoryAction(dialog)).toHaveText('Remove from your categories');
    await dialog.locator('[data-test="expense-cancel"]').click();
    await expect(dialog).toBeHidden();

    // The next open's read is held. It was read while "Studio snacks" was
    // still one of zir categories.
    const late = gate();
    fake.steps['GET /invoicing/expense-categories'] = [{ gate: late.p }];
    dialog = await openEdit(page, 'M-hand-e');
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expense-categories$/).length).toBe(2);
    await categoryAction(dialog).click();
    await expect(categoryAction(dialog)).toHaveText('Restore to your categories');

    late.open();
    await page.waitForTimeout(500);
    await expect(categoryAction(dialog)).toHaveText('Restore to your categories');
    // The list is whole: the starters, Private, and the expense's own
    // removed category.
    await categoryField(dialog).click();
    expect(await optionTexts(page)).toEqual(expect.arrayContaining(['Materials and supplies', 'Other', 'Travel', 'Private', 'Studio snacks']));
  });
  test('the Book categories: a first read older than a Remove does not offer the category again', async ({ page }) => {
    const fake = withExpenses(newFake());
    // "Change what counts" asks first, and that read is held: it was read
    // while "Studio snacks" was still one of zir categories.
    const late = gate();
    fake.steps['GET /invoicing/expense-categories'] = [{ gate: late.p }];
    await open(page, fake);
    await tab(page, 'Book').click();
    await expect(T(page, 'book-panel')).toBeVisible();
    await T(page, 'book-change-summary').click();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expense-categories$/).length).toBe(1);

    // The expense's Edit reads them again, and that read answers.
    const row = page.locator('[data-test="book-row"]:visible').filter({ hasText: 'Kiosk Beispiel' });
    if (await narrowOf(page)) await row.locator('[data-test="book-card-who"]').click();
    else await row.locator('[data-test="book-row-edit"]').click();
    const dialog = page.getByRole('dialog', { name: 'Edit expense' });
    await expect(dialog).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expense-categories$/).length).toBe(2);
    await expect(categoryAction(dialog)).toHaveText('Remove from your categories');
    await categoryAction(dialog).click();
    await expect(categoryAction(dialog)).toHaveText('Restore to your categories');

    late.open();
    await page.waitForTimeout(500);
    await expect(categoryAction(dialog)).toHaveText('Restore to your categories');
    await dialog.locator('[data-test="expense-cancel"]').click();
    await expect(dialog).toBeHidden();
    // "Change what counts" has its list, and says nothing failed.
    await expect(page.locator('[data-test="book-tick-out"]').first()).toBeVisible();
    await expect(T(page, 'book-change').getByText('Your expense categories could not be loaded')).toHaveCount(0);
  });
  test('the PayPal picker: an older read failing late does not cut the list to Other', async ({ page }) => {
    const fake = withExpenses(newFake());
    fake.imported = 2;
    fake.expenseCandidates = [{ transaction_id: '9PP99991PP9999999', paid_on: '2026-10-21', currency: 'EUR', amount_cents: 2500, payee_name: 'Laden Beispiel', note: 'Pinsel', already_imported: false }];
    // The first review's read is held, and fails once the second review's
    // read has answered.
    const late = gate();
    fake.steps['GET /invoicing/expense-categories'] = [{ status: 500, gate: late.p }];
    await open(page, fake);
    const csv = [{ name: 'activity.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Name,Type\n') }];
    const review = T(page, 'paypal-expenses-review');
    await T(page, 'payments-file').setInputFiles(csv);
    await expect(review).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expense-categories$/).length).toBe(1);
    await T(page, 'paypal-expenses-cancel').click();
    await expect(review).toBeHidden();

    await T(page, 'payments-file').setInputFiles(csv);
    await expect(review).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expense-categories$/).length).toBe(2);
    late.open();
    await page.waitForTimeout(500);

    const first = review.locator('[data-test="expense-row"]').first();
    await first.locator('input[type="checkbox"]').check();
    await first.locator('[data-test="expense-row-category"]').click();
    const offered = (await optionTexts(page)).map((t) => t.toLowerCase());
    expect(offered).toEqual(expect.arrayContaining(['materials and supplies', 'travel', 'studio snacks']));
  });

  test('the N26 picker: an older read failing late does not cut the list to Other', async ({ page }) => {
    const fake = withExpenses(newFake());
    fake.n26Files = [{
      filename: 'statement.pdf', document_kind: 'n26_account_statement',
      candidates: [{
        document_kind: 'n26_account_statement', transaction_id: 'stmt-000000000000000000000001', paid_on: '2026-10-01', currency: 'EUR',
        gross_cents: 10000, fee_cents: 0, net_cents: 10000, sender_name: 'Luca Beispiel', note: 'Auftrag 1', already_imported: false,
      }],
      expense_candidates: [{ transaction_id: 'stmt-ou000000000000000000001', paid_on: '2026-10-11', currency: 'EUR', amount_cents: 1090, payee_name: 'Colorificio Esempio', note: 'Pigmenti', already_imported: false }],
    }];
    const late = gate();
    fake.steps['GET /invoicing/expense-categories'] = [{ status: 500, gate: late.p }];
    await open(page, fake);
    const statement = [{ name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') }];
    const review = T(page, 'n26-review');
    await openWaysIn(page);
    await T(page, 'n26-file-input').setInputFiles(statement);
    await expect(review).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expense-categories$/).length).toBe(1);
    await T(page, 'n26-cancel').click();
    await expect(review).toBeHidden();

    await openWaysIn(page);
    await T(page, 'n26-file-input').setInputFiles(statement);
    await expect(review).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expense-categories$/).length).toBe(2);
    late.open();
    await page.waitForTimeout(500);

    const first = review.locator('[data-test="expense-row"]').first();
    await first.locator('input[type="checkbox"]').check();
    await first.locator('[data-test="expense-row-category"]').click();
    const offered = (await optionTexts(page)).map((t) => t.toLowerCase());
    expect(offered).toEqual(expect.arrayContaining(['materials and supplies', 'travel', 'studio snacks']));
  });
  test("Clients: an older read of the same client's figures does not replace the newer", async ({ page }) => {
    const fake = newFake();
    // The first open's read is held, and was read before any invoice to
    // Galerie Nord was issued.
    fake.invoices = [];
    await open(page, fake);
    await tab(page, 'Clients').click();
    const late = gate();
    fake.steps['GET /invoicing/invoices'] = [{ gate: late.p }];
    await openClientEdit(page, 1);
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/invoices$/).length).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(T(page, 'client-form')).toBeHidden();

    fake.invoices = [{ ...issuedInvoice }];
    await openClientEdit(page, 1);
    await expect(T(page, 'client-stats-count')).toHaveText('1');
    await expect(T(page, 'client-stats-total')).toHaveText('€120.00');

    late.open();
    await page.waitForTimeout(500);
    await expect(T(page, 'client-stats-none')).toHaveCount(0);
    await expect(T(page, 'client-stats-count')).toHaveText('1');
  });

  test('Clients: an offer read before a payer became a client offers nothing', async ({ page }) => {
    const fake = newFake();
    fake.payers = [{
      key: 'name:luca beispiel', payer: 'LUCA BEISPIEL', tidied_name: 'Luca Beispiel', payment_ids: [21], payment_count: 1,
      totals: [{ currency: 'EUR', cents: 12000 }], first_paid_on: '2026-10-03', last_paid_on: '2026-10-03',
    }];
    // The tab's first read of the offer is held; it was read while Luca
    // Beispiel was not yet a client.
    const late = gate();
    fake.steps['GET /invoicing/payers/candidates'] = [{ gate: late.p }];
    await open(page, fake);
    await tab(page, 'Clients').click();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/payers\/candidates$/).length).toBe(1);

    // Ze adds Luca Beispiel by hand; the clients change, and the offer is
    // read again: nobody is left to offer.
    await T(page, 'client-add').click();
    await T(page, 'client-name-input').fill('Luca Beispiel');
    await T(page, 'client-save').click();
    await expect(T(page, 'client-form')).toBeHidden();
    await expect(page.locator('[data-test="client-row"]', { hasText: 'Luca Beispiel' })).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/payers\/candidates$/).length).toBe(2);

    late.open();
    await page.waitForTimeout(500);
    await expect(T(page, 'clients-add-from-payments')).toHaveCount(0);
  });
  test("the invoice dialog: an older read of the same draft's removed rows does not replace the newer count", async ({ page }) => {
    const fake = newFake();
    const REMOVED = '2026-11-10T10:00:00Z';
    // An empty draft whose payment was removed; one more payment is removed.
    fake.payments.push(
      pay({ id: 7, transaction_id: 'PP-r7', source: 'paypal', entry: 'import', paid_on: '2026-10-02T00:00:00Z', sender_name: 'Bruno Esempio', note: 'Print', category: 'paid_work', gross_cents: 2000, removed_at: REMOVED }),
      pay({ id: 8, transaction_id: 'PP-r8', source: 'paypal', entry: 'import', paid_on: '2026-10-03T00:00:00Z', sender_name: 'Carla Esempio', note: 'Card', category: 'gift', gross_cents: 1500, removed_at: REMOVED }),
    );
    fake.invoices = [{
      id: 20, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null,
      service_date_from: '2026-10-02T00:00:00Z', service_date_to: '2026-10-02T00:00:00Z', vat_rate_bp: 0, total_cents: 0, currency: 'EUR', payment_ids: [], restorable: [7],
    }];
    await open(page, fake);
    await tab(page, 'Invoices').click();
    const line = T(page, 'draft-no-payment');

    // The first open's read of the removed rows is held: two then.
    const late = gate();
    fake.steps['GET /invoicing/payments?removed=true'] = [{ gate: late.p }];
    const before = sent(fake, 'GET', /^\/invoicing\/payments\?removed=true$/).length;
    await page.locator('[data-test="invoice-row"]').first().click();
    await expect(line).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/payments\?removed=true$/).length).toBe(before + 1);
    await page.getByRole('dialog', { name: 'Draft invoice' }).getByRole('button', { name: 'Close dialog' }).click();
    await expect(line).toBeHidden();

    // PP-r8 is restored elsewhere; the second open reads one.
    fake.payments.find((p) => p.id === 8)!.removed_at = null;
    await page.locator('[data-test="invoice-row"]').first().click();
    await expect(line).toContainText('“Show 1 removed transaction”');

    late.open();
    await page.waitForTimeout(500);
    await expect(line).toContainText('“Show 1 removed transaction”');
  });

  test('the profile: an older read of the draft count does not replace the newer', async ({ page }) => {
    const fake = newFake();
    fake.drafts = 3;
    await open(page, fake);
    const box = page.getByRole('checkbox', { name: /Kleinunternehmerin under § 19 UStG/ });
    const line = T(page, 'profile-vat-drafts');

    // The first open's count is held: three drafts then.
    const late = gate();
    fake.steps['GET /invoicing/profile'] = [{ gate: late.p }];
    await page.locator('[data-test="profile-edit"]:visible').first().click();
    await expect(T(page, 'profile-form')).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/profile$/).length).toBeGreaterThan(1);
    await T(page, 'profile-cancel').click();
    await expect(T(page, 'profile-form')).toHaveCount(0);

    // Two were issued meanwhile; the second open reads one.
    fake.drafts = 1;
    await page.locator('[data-test="profile-edit"]:visible').first().click();
    await box.uncheck();
    await expect(line).toHaveText('1 draft will be worked out again with this setting.');

    late.open();
    await page.waitForTimeout(500);
    await expect(line).toHaveText('1 draft will be worked out again with this setting.');
  });

  test('the profile: a 404 for the logo read before an upload does not say the new logo is gone', async ({ page }) => {
    const fake = newFake();
    fake.logo = PNG;
    // The open's read of the logo is held, and answers 404 after the upload.
    const late = gate();
    fake.steps['GET /invoicing/profile/logo'] = [{ status: 404, gate: late.p }];
    await open(page, fake);
    await page.locator('[data-test="profile-edit"]:visible').first().click();
    await expect(T(page, 'profile-form')).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/profile\/logo$/).length).toBe(1);

    await T(page, 'profile-logo-input').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await T(page, 'profile-save').click();
    await expect(T(page, 'profile-form')).toHaveCount(0);
    await expect.poll(() => sent(fake, 'PUT', /^\/invoicing\/profile$/).length).toBe(1);

    late.open();
    await page.waitForTimeout(500);
    // Opened again, it shows the logo the server holds.
    await page.locator('[data-test="profile-edit"]:visible').first().click();
    await expect(T(page, 'profile-logo-preview')).toBeVisible();
    await expect(T(page, 'profile-logo-none')).toHaveCount(0);
  });

  test('the profile: a logo that arrives after the dialog closed holds no picture', async ({ page }) => {
    const fake = newFake();
    fake.logo = PNG;
    // Every object URL made, less those let go: what the page still holds.
    await page.addInitScript(() => {
      const live = new Set<string>();
      (window as any).__liveUrls = live;
      const make = URL.createObjectURL.bind(URL);
      const drop = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (o: Blob | MediaSource) => {
        const u = make(o);
        live.add(u);
        return u;
      };
      URL.revokeObjectURL = (u: string) => {
        live.delete(u);
        drop(u);
      };
    });
    const late = gate();
    fake.steps['GET /invoicing/profile/logo'] = [{ gate: late.p }];
    await open(page, fake);
    await page.locator('[data-test="profile-edit"]:visible').first().click();
    await expect(T(page, 'profile-form')).toBeVisible();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/profile\/logo$/).length).toBe(1);
    await T(page, 'profile-cancel').click();
    await expect(T(page, 'profile-form')).toHaveCount(0);

    late.open();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as any).__liveUrls.size)).toBe(0);
  });
  test("the payment dialog: one payment's late failed history says nothing under another's", async ({ page }) => {
    const fake = newFake();
    fake.payments.push(
      pay({ id: 11, transaction_id: 'M-hand', source: 'manual', entry: 'manual', method: 'bank_transfer', reference: 'RE-17', paid_on: '2026-10-22T00:00:00Z', sender_name: 'Galerie Nord', note: 'Mural', category: 'paid_work', client_id: 1, gross_cents: 35000 }),
      pay({ id: 12, transaction_id: 'N26-imp', source: 'n26', entry: 'import', paid_on: '2026-10-18T00:00:00Z', sender_name: 'Mara Esempio', reference: 'N26-REF-9', note: 'Portrait', category: 'uncategorised', gross_cents: 45000 }),
    );
    // M-hand's history read is held, and fails once N26-imp's has answered.
    const late = gate();
    fake.steps['GET /invoicing/audit-events?entity_type=payment&entity_id=11'] = [{ status: 500, gate: late.p }];
    await open(page, fake);
    let dialog = await openPaymentEdit(page, 'M-hand');
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/audit-events\?entity_type=payment&entity_id=11$/).length).toBe(1);
    await dialog.locator('[data-test="manual-cancel"]').click();
    await expect(dialog).toBeHidden();

    dialog = await openPaymentEdit(page, 'N26-imp');
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/audit-events\?entity_type=payment&entity_id=12$/).length).toBe(1);
    late.open();
    await page.waitForTimeout(500);
    await dialog.locator('[data-test="edit-history-summary"]').click();
    await expect(dialog.locator('[data-test="edit-history-error"]')).toHaveCount(0);
  });

  test("the expense dialog: one expense's late failed history says nothing under another's", async ({ page }) => {
    const fake = withExpenses(newFake());
    const late = gate();
    fake.steps['GET /invoicing/audit-events?entity_type=expense&entity_id=21'] = [{ status: 500, gate: late.p }];
    await open(page, fake);
    let dialog = await openEdit(page, 'M-hand-e');
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/audit-events\?entity_type=expense&entity_id=21$/).length).toBe(1);
    await dialog.locator('[data-test="expense-cancel"]').click();
    await expect(dialog).toBeHidden();

    dialog = await openEdit(page, 'N26-imp-e');
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/audit-events\?entity_type=expense&entity_id=22$/).length).toBe(1);
    late.open();
    await page.waitForTimeout(500);
    await dialog.locator('[data-test="edit-history-summary"]').click();
    await expect(dialog.locator('[data-test="edit-history-error"]')).toHaveCount(0);
  });
});
