import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app (system_3 #12316): a read that did not answer is never shown
 *  as an empty list or a zero, and a failed refresh keeps the page. Rulings
 *  1-7 of design D2 on the task, as review points 1-4 amend them: the Book
 *  draws no totals without the expenses, a failed refresh says
 *  "Refreshing…" and then that the page may be out of date, the exports go
 *  and no number is named while it is, and a write shows its own answer.
 *  Every call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered FIRST so nothing reaches the live server. Invented records. */

type Json = Record<string, any>;

interface Step {
  status: number;
  // Held until opened, so a test can see the state while the read runs.
  gate?: Promise<void>;
}

interface Fake {
  payments: Json[];
  expenses: Json[];
  invoices: Json[];
  next: number;
  nextId: number;
  receipts: Map<number, Buffer>;
  requests: Array<{ method: string; path: string; body: string }>;
  // The next GETs of a path and query, one step each; then `down` (any
  // query), then the data.
  steps: Record<string, Step[]>;
  // Every GET of a path fails while set, after its gate if it has one.
  down: Record<string, Promise<void> | true>;
}

const pay = (over: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: '',
  client_id: null, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, ...over,
});

const spend = (over: Json): Json => ({ currency: 'EUR', client_id: null, reference: '', payee: '', removed_at: null, ...over });

function newFake(): Fake {
  return {
    payments: [
      pay({
        id: 5, transaction_id: 'PP-P5', source: 'paypal', entry: 'import', paid_on: '2026-10-20T00:00:00Z', created_at: '2026-10-21T09:00:00Z',
        sender_name: 'Atelier Esempio', note: 'Poster series', category: 'paid_work', client_id: 1, gross_cents: 30000,
      }),
      pay({
        id: 6, transaction_id: 'M-p6', source: 'manual', entry: 'manual', method: 'cash', paid_on: '2026-10-21T00:00:00Z', created_at: '2026-10-21T18:00:00Z',
        sender_name: 'Nachbar Esempio', note: 'Cash', category: 'uncategorised', gross_cents: 4000,
      }),
      pay({
        id: 3, transaction_id: 'M-p3', source: 'manual', entry: 'manual', method: 'cash', paid_on: '2026-09-20T00:00:00Z', created_at: '2026-09-20T10:00:00Z',
        sender_name: 'Oma Esempio', note: 'Birthday', category: 'gift', gross_cents: 5000,
      }),
    ],
    expenses: [
      spend({
        id: 102, transaction_id: 'M-e2', source: 'manual', entry: 'manual', paid_on: '2026-09-28T00:00:00Z', created_at: '2026-09-28T18:00:00Z',
        payee: 'Deutsche Bahn', note: 'Train to Leipzig', category: 'travel', amount_cents: 8900,
      }),
    ],
    invoices: [],
    next: 2,
    nextId: 10,
    receipts: new Map(),
    requests: [],
    steps: {},
    down: {},
  };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const fail = (route: Route, status = 500) => json(route, status, { error: { code: 'internal', message: 'the server did not answer' } });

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
  };
}

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    // The removed rows are read from the same paths with `?removed=true`:
    // logged and scripted under path and query, so they are never mistaken
    // for the lists' own reads.
    fake.requests.push({ method, path: path + url.search, body: req.postData() || '' });
    if (method === 'GET' && url.searchParams.get('removed')) return json(route, 200, { payments: [], expenses: [] });
    if (method === 'GET') {
      const step = fake.steps[path + url.search]?.shift();
      if (step) {
        if (step.gate) await step.gate;
        if (step.status !== 200) return fail(route, step.status);
      } else if (fake.down[path]) {
        const d = fake.down[path];
        if (d !== true) await d;
        return fail(route);
      }
    }
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: fake.next } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/invoices' && method === 'GET') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: fake.invoices.filter((i) => !status || i.status === status) });
    }
    if (path === '/invoicing/invoices/generate' && method === 'POST') {
      const { month } = JSON.parse(req.postData() || '{}');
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
      return json(route, 201, out);
    }
    const invoice = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (invoice && method === 'GET') {
      const inv = fake.invoices.find((i) => i.id === Number(invoice[1]));
      return inv ? json(route, 200, detailOf(fake, inv)) : json(route, 404, { error: { code: 'not_found', message: 'Invoice not found' } });
    }
    const patch = path.match(/^\/invoicing\/(payments|expenses)\/(\d+)$/);
    if (patch && method === 'PATCH') {
      const list = patch[1] === 'payments' ? fake.payments : fake.expenses;
      const record = list.find((r) => r.id === Number(patch[2]));
      if (!record) return json(route, 404, { error: { code: 'not_found', message: 'not found' } });
      Object.assign(record, JSON.parse(req.postData() || '{}'));
      return json(route, 200, patch[1] === 'payments' ? { payment: record } : { expense: record });
    }
    const remove = path.match(/^\/invoicing\/(payments|expenses)\/remove$/);
    if (remove && method === 'POST') {
      const { ids } = JSON.parse(req.postData() || '{}');
      if (remove[1] === 'payments') fake.payments = fake.payments.filter((r) => !ids.includes(r.id));
      else fake.expenses = fake.expenses.filter((r) => !ids.includes(r.id));
      return json(route, 200, { action: 'remove', ids });
    }
    const receipt = path.match(/^\/invoicing\/expenses\/(\d+)\/receipt$/);
    if (receipt && method === 'GET') {
      const body = fake.receipts.get(Number(receipt[1]));
      if (!body) return json(route, 404, { error: { code: 'not_found', message: 'No receipt is attached' } });
      return route.fulfill({ status: 200, contentType: 'application/pdf', headers: { 'Content-Disposition': 'attachment; filename="receipt.pdf"' }, body });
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
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const refreshLine = (page: Page) => page.locator('[data-test="invoicing-refresh-line"]');
const ROWS = '[data-test="payment-row"], [data-test="expense-row"]';
const row = (page: Page, txn: string) => page.locator(ROWS).and(page.locator(`[data-txn="${txn}"]`));
const select = (page: Page, txn: string) => row(page, txn).locator('[data-test="payment-select"]').getByRole('checkbox');
const sent = (fake: Fake, method: string, path: RegExp) => fake.requests.filter((r) => r.method === method && path.test(r.path));

test.describe('#12316 a read that did not answer is said, and a failed refresh keeps the page', () => {
  test('ruling 1: the Book draws no totals while the expenses have not arrived, and "Try again" brings the true ones', async ({ page }) => {
    const fake = newFake();
    // The retry's read is held: its "Try again" is not a refresh of anything
    // on the page, so no "Refreshing…" shows while it runs (design c86191).
    const retry = gate();
    fake.steps['/invoicing/expenses'] = [{ status: 500 }, { status: 200, gate: retry.p }];
    await open(page, fake);
    await tab(page, 'Book').click();

    const unread = page.locator('[data-test="book-expenses-unread"]');
    await expect(unread).toContainText('The Book could not be loaded: your expenses did not arrive.');
    await expect(page.locator('[data-test="book-period"]')).toHaveCount(0);
    await expect(page.locator('[data-test="total-out"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-export"]')).toHaveCount(0);

    await page.locator('[data-test="book-expenses-retry"]').click();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expenses$/).length).toBe(2);
    await expect(refreshLine(page)).toHaveCount(0);
    retry.open();
    await expect(unread).toHaveCount(0);
    // The year so far: In 300.00 (paid work), Out 89.00, Result 211.00.
    const period = page.locator('[data-test="book-period"]');
    await expect(period).toContainText('300.00');
    await expect(period).toContainText('89.00');
    await expect(period).toContainText('211.00');
    await expect(page.locator('[data-test="book-export"]')).toBeVisible();
  });

  test('ruling 1: Transactions lists the payments and says the expenses are missing', async ({ page }) => {
    const fake = newFake();
    fake.steps['/invoicing/expenses'] = [{ status: 500 }];
    await open(page, fake);
    await expect(page.locator('[data-test="transactions-expenses-unread"]')).toContainText('Your expenses could not be loaded, so only payments are listed.');
    await expect(row(page, 'PP-P5')).toBeVisible();
    await expect(page.locator('[data-test="expense-row"]')).toHaveCount(0);

    await page.locator('[data-test="transactions-expenses-retry"]').click();
    await expect(page.locator('[data-test="transactions-expenses-unread"]')).toHaveCount(0);
    await page.locator('[data-test="ledger-group"]:not([open]) > [data-test="ledger-group-summary"]').first().click();
    await expect(row(page, 'M-e2')).toBeVisible();
  });

  // Desk width: the row's own category select is the table's.
  async function pickNotInvoiced(page: Page, fake: Fake): Promise<number> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, fake);
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: 'Not invoiced (2)', exact: true }).click();
    await expect(row(page, 'PP-P5')).toBeVisible();
    await expect(row(page, 'M-p6')).toBeVisible();
    return page.locator('[data-test="ledger-group"][open]').count();
  }

  // Design c86169 items 2 and 3: while the page may be out of date the Export
  // group stays, both files disabled and described by the reason under its
  // heading; when a refresh arrives they are enabled and the reason goes.
  async function expectExports(page: Page, offered: boolean): Promise<void> {
    const csv = page.locator('[data-test="book-report-csv"]');
    const pdf = page.locator('[data-test="book-pdf"]');
    await expect(page.locator('[data-test="book-export"]')).toBeVisible();
    await expect(page.locator('[data-test="book-report-month"]')).toBeVisible();
    if (offered) {
      await expect(page.locator('[data-test="book-export-stale"]')).toHaveCount(0);
      await expect(csv).toBeEnabled();
      await expect(pdf).toBeEnabled();
      return;
    }
    await expect(page.locator('[data-test="book-export-stale"]')).toContainText('The exports are not offered while this page may be out of date.');
    await expect(page.locator('[data-test="book-export-retry"]')).toHaveText('Try again');
    for (const b of [csv, pdf]) {
      await expect(b).toBeDisabled();
      await expect(b).toHaveAttribute('aria-describedby', /(^| )book-export-stale( |$)/);
    }
  }

  // The refund and reversal rows (system_3 #13055, design c90729): once they
  // have arrived, a failed refresh of them is the stale case, not the unread
  // one. The Book stays, and its exports wait.
  test('a failed refresh of the refund rows after they arrived keeps the Book, and the exports wait', async ({ page }) => {
    const fake = newFake();
    await pickNotInvoiced(page, fake);
    fake.steps['/invoicing/paypal-rows'] = [{ status: 500 }, { status: 500 }];
    await row(page, 'M-p6').locator('[data-test="payment-category"]').click();
    await page.getByRole('option', { name: 'Paid work', exact: true }).click();
    await expect(page.locator('[data-test="invoicing-refresh-failed"]')).toHaveText('The last refresh failed, so this page may be out of date.');
    await tab(page, 'Book').click();
    await expect(page.locator('[data-test="book-rows-unread"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-month"]').first()).toBeVisible();
    await expectExports(page, false);
  });

  test('both reads missing: one line, and its Try again retries both', async ({ page }) => {
    const fake = newFake();
    fake.steps['/invoicing/expenses'] = [{ status: 500 }];
    fake.steps['/invoicing/paypal-rows'] = [{ status: 500 }];
    await open(page, fake);
    await tab(page, 'Book').click();
    await expect(page.locator('[data-test="book-expenses-unread"]')).toContainText('The Book could not be loaded: your expenses, refunds and reversals did not arrive.');
    await expect(page.locator('[data-test="book-rows-unread"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-month"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-export"]')).toHaveCount(0);
    const before = fake.requests.length;
    await page.locator('[data-test="book-expenses-retry"]').click();
    // The Book's period needs both reads, and the rows are read last, so
    // wait for it before reading what the retry asked for.
    await expect(page.locator('[data-test="book-period"]')).toBeVisible();
    await expect(page.locator('[data-test="book-expenses-unread"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-rows-unread"]')).toHaveCount(0);
    const again = fake.requests.slice(before).map((r) => r.path);
    expect(again).toContain('/invoicing/expenses');
    expect(again).toContain('/invoicing/paypal-rows');
  });

  test('a refresh that fails once says "Refreshing…", the one more try answers, and no line stays', async ({ page }) => {
    const fake = newFake();
    await pickNotInvoiced(page, fake);
    // One failure (500), then the retry is held so "Refreshing…" can be seen, and answers.
    const retry = gate();
    fake.steps['/invoicing/clients'] = [{ status: 500 }, { status: 200, gate: retry.p }];
    await row(page, 'M-p6').locator('[data-test="payment-category"]').click();
    await page.getByRole('option', { name: 'Paid work', exact: true }).click();
    await expect(refreshLine(page)).toHaveText('Refreshing…');
    await expect(row(page, 'M-p6').locator('[data-test="payment-category"]')).toContainText('Paid work');
    // "Refreshing…" is the line's first form: the exports are disabled at once.
    await tab(page, 'Book').click();
    await expectExports(page, false);
    retry.open();
    await expect(refreshLine(page)).toHaveCount(0);
    await expectExports(page, true);
  });

  test('a refresh that fails twice after a category change keeps the tab, filter, ticks and months, and the row shows the write', async ({ page }) => {
    const fake = newFake();
    const openMonths = await pickNotInvoiced(page, fake);
    await select(page, 'PP-P5').check();
    await select(page, 'M-p6').check();

    // Two failures (500): the refresh after the write, and the one more try,
    // which is held so "Refreshing…" can be seen.
    const second = gate();
    fake.steps['/invoicing/clients'] = [{ status: 500 }, { status: 500, gate: second.p }];
    await row(page, 'M-p6').locator('[data-test="payment-category"]').click();
    await page.getByRole('option', { name: 'Paid work', exact: true }).click();
    await expect(refreshLine(page)).toHaveText('Refreshing…');
    second.open();
    await expect(page.locator('[data-test="invoicing-refresh-failed"]')).toHaveText('The last refresh failed, so this page may be out of date.');
    await expect(page.locator('[data-test="invoicing-refresh-retry"]')).toHaveText('Try again');

    // The write's own answer is on the row; nothing else moved.
    expect(sent(fake, 'PATCH', /^\/invoicing\/payments\/6$/)).toHaveLength(1);
    await expect(row(page, 'M-p6').locator('[data-test="payment-category"]')).toContainText('Paid work');
    await expect(tab(page, 'Transactions')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-test="invoice-filter"]')).toContainText('Not invoiced');
    await expect(select(page, 'PP-P5')).toBeChecked();
    await expect(select(page, 'M-p6')).toBeChecked();
    await expect(page.locator('[data-test="ledger-group"][open]')).toHaveCount(openMonths);

    // The line stands on every tab; the Book's exports stay, disabled, and
    // the Export group's own "Try again" runs the same refresh.
    await tab(page, 'Book').click();
    await expect(page.locator('[data-test="invoicing-refresh-failed"]')).toBeVisible();
    await expectExports(page, false);

    await page.locator('[data-test="book-export-retry"]').click();
    await expect(refreshLine(page)).toHaveCount(0);
    await expectExports(page, true);
  });

  test('a read that has never answered stays in its own place: failing again on a refresh puts up no refresh line', async ({ page }) => {
    const fake = newFake();
    // The expenses fail on the first load and on the refresh after the write;
    // that second read is held, so a "Refreshing…" that flashed would be seen
    // (design c86191: no refresh line in any form for a never-answered read).
    const held = gate();
    fake.steps['/invoicing/expenses'] = [{ status: 500 }, { status: 500, gate: held.p }];
    await pickNotInvoiced(page, fake);
    await expect(page.locator('[data-test="transactions-expenses-unread"]')).toBeVisible();
    await row(page, 'M-p6').locator('[data-test="payment-category"]').click();
    await page.getByRole('option', { name: 'Paid work', exact: true }).click();
    await expect.poll(() => sent(fake, 'GET', /^\/invoicing\/expenses$/).length).toBe(2);
    await expect(refreshLine(page)).toHaveCount(0);
    held.open();
    await expect(row(page, 'M-p6').locator('[data-test="payment-category"]')).toContainText('Paid work');
    await expect(page.locator('[data-test="transactions-expenses-unread"]')).toBeVisible();
    await expect(refreshLine(page)).toHaveCount(0);
  });

  test('amendment 3: an edit through the dialog shows its own answer while the refresh fails twice', async ({ page }) => {
    const fake = newFake();
    await pickNotInvoiced(page, fake);
    fake.steps['/invoicing/clients'] = [{ status: 500 }, { status: 500 }];
    await row(page, 'M-p6').locator('[data-test="payment-edit"]').click();
    await page.locator('[data-test="manual-amount"]').fill('45,00');
    await page.locator('[data-test="manual-save"]').click();
    await expect(page.locator('[data-test="invoicing-refresh-failed"]')).toBeVisible();
    expect(JSON.parse(sent(fake, 'PATCH', /^\/invoicing\/payments\/6$/)[0].body).gross_cents).toBe(4500);
    await expect(row(page, 'M-p6')).toContainText('45.00');
    await expect(row(page, 'M-p6')).not.toContainText('40.00');
  });

  test('amendment 3: a remove drops the row it names while the refresh fails twice', async ({ page }) => {
    const fake = newFake();
    await pickNotInvoiced(page, fake);
    fake.steps['/invoicing/clients'] = [{ status: 500 }, { status: 500 }];
    await select(page, 'M-p6').check();
    const remove = page.locator('[data-test="bulk-remove"]');
    await remove.click();
    await expect(remove).toHaveText('Remove 1 transaction');
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await remove.click();
    await expect(page.locator('[data-test="invoicing-refresh-failed"]')).toBeVisible();
    expect(JSON.parse(sent(fake, 'POST', /^\/invoicing\/payments\/remove$/)[0].body)).toEqual({ ids: [6] });
    await expect(row(page, 'M-p6')).toHaveCount(0);
    await expect(row(page, 'PP-P5')).toBeVisible();
    // The line's own "Try again" brings a refresh, and the line goes.
    await page.locator('[data-test="invoicing-refresh-retry"]').click();
    await expect(refreshLine(page)).toHaveCount(0);
    await expect(row(page, 'M-p6')).toHaveCount(0);
  });

  test('amendment 4: while the page may be out of date, the draft names no number', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await tab(page, 'Invoices').click();
    await expect(page.locator('[data-test="generate-invoices"]')).toBeVisible();
    // The refresh after Generate fails both tries.
    fake.steps['/invoicing/profile'] = [{ status: 500 }, { status: 500 }];
    await page.locator('[data-test="generate-invoices"]').click();
    const note = page.locator('[data-test="review-accept-note"]');
    await expect(note).toContainText("Accept issues it with the next number and today's date.");
    await expect(note).not.toContainText('2026-002');
    await expect(page.locator('[data-test="invoicing-refresh-failed"]')).toBeAttached();
  });

  test('ruling 6: the Invoices list and Statistics say loading, then failed, and never their empty sentences', async ({ page }) => {
    const fake = newFake();
    const held = gate();
    fake.down['/invoicing/invoices'] = held.p;
    await open(page, fake);
    await tab(page, 'Invoices').click();
    await expect(page.locator('[data-test="invoices-loading"]')).toHaveText('Loading invoices…');
    await expect(page.locator('[data-test="invoices-chart-loading"]')).toHaveText('Loading statistics…');
    const empties = page.locator('[data-test="invoices-empty"], [data-test="invoices-month-empty"], [data-test="invoices-chart-empty"]');
    await expect(empties).toHaveCount(0);

    held.open();
    await expect(page.locator('[data-test="invoices-error"]')).toBeVisible();
    await expect(page.locator('[data-test="invoices-retry"]')).toHaveText('Try again');
    await expect(page.locator('[data-test="invoices-chart-error"]')).toContainText('The statistics could not be loaded.');
    await expect(page.locator('[data-test="invoices-loading"]')).toBeHidden();
    await expect(empties).toHaveCount(0);

    // Once the reads answer, the empty sentence is true and may be said.
    delete fake.down['/invoicing/invoices'];
    await page.locator('[data-test="invoices-chart-retry"]').click();
    await expect(page.locator('[data-test="invoices-chart-empty"]')).toHaveText('No issued invoices yet.');
    await page.locator('[data-test="invoices-retry"]').click();
    await expect(page.locator('[data-test="invoices-error"]')).toHaveCount(0);
  });

  test('ruling 7: a receipt that could not be read offers "Try again" and no "Attach receipt"; a failed download says so', async ({ page }) => {
    const fake = newFake();
    fake.receipts.set(102, Buffer.from('%PDF-1.4\n%%EOF'));
    fake.steps['/invoicing/expenses/102/receipt'] = [{ status: 500 }];
    await open(page, fake);
    await tab(page, 'Book').click();
    // The expense is in September, a folded month; the one expense's button
    // is drawn once per width (card or table), so take the shown one.
    const folded = page.locator('[data-test="book-month"]:not([open]) > [data-test="month-head"]');
    for (let left = await folded.count(); left > 0; left = await folded.count()) await folded.first().click();
    await page.locator('[data-test="book-expense-receipt"]:visible').click();
    await expect(page.locator('[data-test="receipt-dialog"]')).toBeVisible();

    await expect(page.locator('[data-test="receipt-read-error"]')).toContainText('The receipt could not be loaded.');
    await expect(page.locator('[data-test="receipt-attach"]')).toHaveCount(0);
    await page.locator('[data-test="receipt-retry"]').click();
    await expect(page.locator('[data-test="receipt-read-error"]')).toHaveCount(0);
    await expect(page.locator('[data-test="receipt-download"]')).toBeVisible();

    fake.down['/invoicing/expenses/102/receipt'] = true;
    await page.locator('[data-test="receipt-download"]').click();
    await expect(page.locator('[data-test="receipt-download-error"]')).toHaveText('The receipt could not be downloaded. Try again.');
  });
});

// system_3 #13701, design ack c86964: a refresh that a newer refresh overtakes
// counts as nothing. Only the newest refresh's outcome sets the refresh line
// and the page; an overtaken one makes no second try.
test.describe('#13701 an overtaken refresh counts as nothing', () => {
  const clientsGets = (fake: Fake) => sent(fake, 'GET', /^\/invoicing\/clients$/).length;
  const category = (page: Page, txn: string) => row(page, txn).locator('[data-test="payment-category"]');
  const choose = async (page: Page, txn: string, name: string) => {
    await category(page, txn).click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  async function notInvoiced(page: Page, fake: Fake): Promise<void> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, fake);
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: 'Not invoiced (2)', exact: true }).click();
    await expect(row(page, 'M-p6')).toBeVisible();
  }

  test('a held refresh that fails after a newer save\'s refresh answered puts up no refresh line and makes no second try', async ({ page }) => {
    const fake = newFake();
    await notInvoiced(page, fake);
    // The first save's refresh is held and fails; the second save's refresh
    // answers; a third clients read, the old refresh's second try, would fail.
    const old = gate();
    fake.steps['/invoicing/clients'] = [{ status: 500, gate: old.p }, { status: 200 }, { status: 500 }];
    const before = clientsGets(fake);
    await choose(page, 'M-p6', 'Paid work');
    await expect.poll(() => clientsGets(fake)).toBe(before + 1);
    await choose(page, 'M-p6', 'Uncategorised');
    await expect.poll(() => clientsGets(fake)).toBe(before + 2);
    await expect(category(page, 'M-p6')).toContainText('Uncategorised');
    await expect(refreshLine(page)).toHaveCount(0);

    const late = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/invoicing/clients' && r.status() === 500);
    old.open();
    await late;
    await page.waitForTimeout(500);
    await expect(refreshLine(page)).toHaveCount(0);
    expect(clientsGets(fake)).toBe(before + 2);
    await expect(category(page, 'M-p6')).toContainText('Uncategorised');
  });

  test('a held refresh that answers after a newer save\'s refresh does not put back the rows it read before that save', async ({ page }) => {
    const fake = newFake();
    await notInvoiced(page, fake);
    // The first save's refresh is held on its clients read; its payments read
    // answered at once, with M-p6 as Paid work.
    const old = gate();
    fake.steps['/invoicing/clients'] = [{ status: 200, gate: old.p }];
    const before = clientsGets(fake);
    await choose(page, 'M-p6', 'Paid work');
    await expect.poll(() => clientsGets(fake)).toBe(before + 1);
    await choose(page, 'M-p6', 'Uncategorised');
    await expect.poll(() => clientsGets(fake)).toBe(before + 2);
    await expect(category(page, 'M-p6')).toContainText('Uncategorised');

    const late = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/invoicing/clients' && r.status() === 200);
    old.open();
    await late;
    await page.waitForTimeout(500);
    await expect(category(page, 'M-p6')).toContainText('Uncategorised');
    await expect(refreshLine(page)).toHaveCount(0);
  });
});
