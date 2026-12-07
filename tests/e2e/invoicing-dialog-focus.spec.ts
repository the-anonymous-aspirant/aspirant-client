import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';

/** Where focus is when an Invoices dialog opens, and after an act in one
 *  (system_3 #12303, from the #11498 review's finding W2-12).
 *
 *  - A dialog opened to type into opens in its first field (ruling 1): Add
 *    client, Enter payment by hand, Enter expense by hand, Save as preset.
 *  - Every other dialog opens on its panel, which its title names, and
 *    never on the corner ✕ (rulings 2 and 3; the panel is the design
 *    system's default since aspirant-design-system PR 163).
 *  - An act inside the Receipt dialog keeps focus in it (ruling 4).
 *  - The N26 and PayPal reviews, which close themselves, return focus to
 *    their import button, or at 390 to "Add or import" when the fold hides
 *    it (ruling 5).
 *  - A download keeps focus on its button (ruling 6).
 *  - The two hidden file inputs are not Tab stops (ruling 6b).
 *
 *  Every call is answered by an in-memory fake, and a catch-all /api/ → 404
 *  is registered FIRST. The writes that end a loading state answer after
 *  300ms, so the button really is loading (natively disabled) when it is
 *  pressed. Every name and amount is invented. */

type Json = Record<string, any>;

const SLOW = 300;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Fake {
  receipts: Set<number>;
  // The drafts Generate made; the review reads each back.
  generated: Json[];
}

const newFake = (receipts: number[] = []): Fake => ({ receipts: new Set(receipts), generated: [] });

const PROFILE = { full_name: 'Flower Example', address: 'Beispielweg 1\n10117 Berlin', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 3 };
const CLIENTS = [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin', email: '', paypal_email: '' }];
const PAYMENTS = [
  { id: 10, kind: 'incoming', source: 'paypal', entry: 'import', transaction_id: 'TX1', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: '', note: 'Wandbild Juli', category: 'paid_work', client_id: 1 },
  { id: 11, kind: 'incoming', source: 'paypal', entry: 'import', transaction_id: 'TX2', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', gross_cents: 5000, sender_name: 'Tante Beispiel', sender_email: '', note: 'Geburtstag', category: 'gift', client_id: null },
];
const EXPENSES = [
  { id: 101, source: 'manual', entry: 'manual', transaction_id: 'M-e101', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', amount_cents: 4599, note: 'Leinwand', reference: 'Malbedarf Muster', category: 'materials and supplies', client_id: null },
];
const inv = (id: number, over: Json = {}): Json => ({
  id, status: 'draft', client_id: 1, client_name: 'Galerie Nord', service_date_from: '2026-07-01T00:00:00Z', service_date_to: '2026-07-05T00:00:00Z',
  vat_rate_bp: 0, currency: 'EUR', invoice_number: null, issue_date: null, total_cents: 20000, ...over,
});
const INVOICES = [
  inv(100),
  inv(101, { status: 'issued', invoice_number: '2026-001', number: 1, issue_date: '2026-07-06T00:00:00Z' }),
  inv(102, { status: 'cancelled', invoice_number: '2026-002', number: 2, issue_date: '2026-07-06T00:00:00Z', cancel_reason: 'Doppelt', cancelled_at: '2026-07-07T09:00:00Z' }),
];
const SELECTION = { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] };
const CATEGORIES = ['materials and supplies', 'travel', 'other'].map((name, i) => ({ id: i + 1, name, counts_as: name, builtin: true, created_at: '2026-01-01T00:00:00Z' }));

// A real 1x1 PNG, so the receipt preview decodes.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() || '';

    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: PROFILE, next_numbers: {} });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: CLIENTS });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: PAYMENTS });
    if (path === '/invoicing/expenses' && method === 'GET') {
      return json(route, 200, { expenses: EXPENSES.map((e) => ({ ...e, has_receipt: fake.receipts.has(e.id) })) });
    }
    if (path === '/invoicing/payments/removed' || path === '/invoicing/expenses/removed') return json(route, 200, { payments: [], expenses: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: INVOICES });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/expense-categories' && method === 'GET') return json(route, 200, { categories: CATEGORIES });
    if (path === '/invoicing/book/selection' && method === 'GET') return json(route, 200, SELECTION);
    // A warning, so nothing downloads on open: the screen waits on "Download
    // anyway" and focus is the opening's alone.
    if (path === '/invoicing/validation') return json(route, 200, { ok: true, violations: [], warnings: [{ code: 'total_mismatch_payments', message: 'Invoice 2026-001 totals €200.00, its payments €190.00.' }] });
    if (path === '/invoicing/payers/candidates') {
      return json(route, 200, {
        payers: [{ key: 'name:luca beispiel', payer: 'LUCA BEISPIEL', tidied_name: 'Luca Beispiel', payment_ids: [10], payment_count: 1, totals: [{ currency: 'EUR', cents: 35000 }], first_paid_on: '2026-07-14', last_paid_on: '2026-07-14' }],
        left_out: {},
      });
    }

    // The invoice editor, opened from the list or by Generate.
    const one = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (one && method === 'GET') {
      const found = [...INVOICES, ...fake.generated].find((i) => i.id === Number(one[1]));
      if (!found) return json(route, 404, { error: { code: 'not_found', message: 'no invoice' } });
      return json(route, 200, { invoice: found, line_items: [{ id: 1, position: 1, description: 'Wandbild', quantity_milli: 1000, unit_price_cents: 20000, line_total_cents: 20000 }], payments: [], warnings: [] });
    }
    if (path === '/invoicing/invoices/generate' && method === 'POST') {
      const ids: number[] = JSON.parse(body).payment_ids;
      const out = ids.map((pid, n) => {
        const p = PAYMENTS.find((x) => x.id === pid)!;
        const draft = inv(200 + n, { client_id: p.client_id, service_date_from: p.paid_on, service_date_to: p.paid_on, total_cents: p.gross_cents });
        fake.generated.push(draft);
        return { invoice: draft, line_items: [{ id: 1, position: 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents }], payments: [p], warnings: [] };
      });
      return json(route, 201, { invoices: out, skipped: [] });
    }

    // Downloads: slow, so the button is loading when it is pressed.
    if (path === '/invoicing/export/clients.csv' || path === '/invoicing/export/book-report.csv') {
      await wait(SLOW);
      const name = path.endsWith('clients.csv') ? 'Kunden.csv' : 'Auswertung.csv';
      return route.fulfill({ status: 200, contentType: 'text/csv', headers: { 'Content-Disposition': `attachment; filename="${name}"` }, body: 'a,b\n1,2\n' });
    }

    // The receipt of an expense.
    const receipt = path.match(/^\/invoicing\/expenses\/(\d+)\/receipt$/);
    if (receipt) {
      const id = Number(receipt[1]);
      if (method === 'GET') {
        if (!fake.receipts.has(id)) return json(route, 404, { error: { code: 'not_found', message: 'No receipt is attached' } });
        return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Content-Disposition': `attachment; filename="receipt-${id}.png"` }, body: PNG });
      }
      if (method === 'PUT') {
        await wait(SLOW);
        fake.receipts.add(id);
        return json(route, 200, { receipt: { content_type: 'image/png', filename: 'receipt', sha256: 'deadbeef', size_bytes: PNG.length }, saved: true });
      }
      if (method === 'DELETE') {
        await wait(SLOW);
        fake.receipts.delete(id);
        return json(route, 200, { deleted: true });
      }
    }

    // N26: the parse is slow, so "Import N26 files" is loading when the
    // review opens.
    if (path === '/invoicing/payments/import-n26/parse' && method === 'POST') {
      await wait(SLOW);
      return json(route, 200, {
        files: [{
          filename: 'conferma.pdf', document_kind: 'n26_transfer_confirmation',
          candidates: [{ document_kind: 'n26_transfer_confirmation', transaction_id: 'a1b2c3d4-0e15-4a6f-9bd0-000000000001', paid_on: '2026-07-14', currency: 'EUR', gross_cents: 25000, fee_cents: 0, net_cents: 25000, sender_name: 'Mara Esempio', note: 'Wandbild', already_imported: false }],
        }],
      });
    }
    if (path === '/invoicing/payments/import-n26/confirm' && method === 'POST') {
      return json(route, 200, { summary: { confirmed: 1, duplicates: 0, removed_earlier: 0, deleted_earlier: 0 } });
    }

    // PayPal: the import is slow, and offers one outgoing payment as an expense.
    if (path === '/invoicing/payments/import' && method === 'POST') {
      await wait(SLOW);
      return json(route, 200, {
        summary: { rows_read: 2, imported: 1, duplicates: 0, skipped: 1, withdrawals: 0, skipped_reasons: { outgoing: 1 } },
        expense_candidates: [{ transaction_id: '8HH88881HH8888888', paid_on: '2026-07-21', currency: 'EUR', amount_cents: 2500, payee_name: 'Laden Beispiel', note: 'Pinsel', already_imported: false }],
      });
    }
    if (path === '/invoicing/expenses/import-paypal/confirm' && method === 'POST') {
      const rows: Json[] = JSON.parse(body).rows;
      return json(route, 200, { summary: { confirmed: rows.length, duplicates: 0 } });
    }

    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake = newFake()): Promise<void> {
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Invoices', level: 1 })).toBeVisible();
}

async function showTab(page: Page, name: 'Transactions' | 'Invoices' | 'Book' | 'Clients'): Promise<void> {
  await page.getByRole('tab', { name }).click();
}

// Where focus is, in one word: the page, the dialog's panel, its ✕, or the
// data-test of the focused control (or of its nearest marked ancestor).
const focusOf = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return 'body';
    if (el.matches('.modal__panel[role="dialog"]')) return 'panel';
    if (el.matches('.modal__close')) return 'close';
    const marked = el.closest('[data-test]');
    return `data-test:${marked ? marked.getAttribute('data-test') : el.tagName.toLowerCase()}`;
  });

const narrow = (page: Page) => page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);

// Opens the first visible of several selectors: a desktop row's own button,
// or a phone card's body.
async function clickShown(page: Page, ...selectors: string[]): Promise<void> {
  for (const sel of selectors) {
    const loc = page.locator(`${sel}:visible`).first();
    if (await loc.count()) {
      await loc.click();
      return;
    }
  }
  throw new Error(`none shown: ${selectors.join(', ')}`);
}

// An invoice from the list: a phone's card, or a desktop row's Open.
async function openInvoice(page: Page, id: number, status: string, number: string | null): Promise<void> {
  await showTab(page, 'Invoices');
  const card = page.locator(`[data-test="invoice-row"][data-invoice-id="${id}"]:visible`);
  if (await card.count()) await card.click();
  else {
    const row = number
      ? page.locator('tr', { has: page.getByText(number, { exact: true }) })
      : page.locator('tr', { has: page.locator('[data-test="draft-number"]') });
    await row.locator('[data-test="invoice-open"]').click();
  }
  await expect(page.locator(`[data-test="invoice-editor"][data-status="${status}"]`)).toBeVisible();
}

interface Case {
  name: string;
  // The dialog's accessible name once open.
  dialog: string | RegExp;
  open: (page: Page) => Promise<void>;
  // 'panel', or the data-test of the first field.
  focus: string;
}

const CASES: Case[] = [
  {
    name: 'Add client', dialog: 'Add client', focus: 'data-test:client-name-input',
    open: async (page) => {
      await showTab(page, 'Clients');
      await page.locator('[data-test="client-add"]').click();
    },
  },
  {
    name: 'Edit client', dialog: 'Edit client', focus: 'panel',
    open: async (page) => {
      await showTab(page, 'Clients');
      await clickShown(page, '[data-test="client-edit-1"]', '[data-test="card-body"]');
    },
  },
  {
    name: 'Enter payment by hand', dialog: 'Enter payment by hand', focus: 'data-test:manual-date',
    open: async (page) => {
      await openWaysIn(page);
      await page.locator('[data-test="manual-new"]').click();
    },
  },
  {
    name: 'Edit payment', dialog: 'Edit payment', focus: 'panel',
    open: async (page) => {
      const row = page.locator('[data-test="payment-row"][data-txn="TX1"]');
      await expect(row).toBeVisible();
      if (await narrow(page)) await row.locator('[data-test="row-who"]').click();
      else await row.locator('[data-test="payment-edit"]').click();
    },
  },
  {
    name: 'Enter expense by hand', dialog: 'Enter expense by hand', focus: 'data-test:expense-date',
    open: async (page) => {
      await openWaysIn(page);
      await page.locator('[data-test="expense-new"]').click();
    },
  },
  {
    name: 'Edit expense', dialog: 'Edit expense', focus: 'panel',
    open: async (page) => {
      const row = page.locator('[data-test="expense-row"][data-txn="M-e101"]');
      await expect(row).toBeVisible();
      if (await narrow(page)) await row.locator('[data-test="row-who"]').click();
      else await row.locator('[data-test="expense-edit"]').click();
    },
  },
  {
    name: 'a draft invoice', dialog: /./, focus: 'panel',
    open: async (page) => {
      await openInvoice(page, 100, 'draft', null);
    },
  },
  {
    name: 'an issued invoice', dialog: /./, focus: 'panel',
    open: async (page) => {
      await openInvoice(page, 101, 'issued', '2026-001');
    },
  },
  {
    name: 'a cancelled invoice', dialog: /./, focus: 'panel',
    open: async (page) => {
      await openInvoice(page, 102, 'cancelled', '2026-002');
    },
  },
  {
    name: 'the Generate review', dialog: /./, focus: 'panel',
    open: async (page) => {
      await page.getByRole('checkbox', { name: 'Select TX1' }).check();
      await page.locator('[data-test="generate-selected"]').click();
      await expect(page.locator('[data-test="invoice-editor"][data-status="draft"]')).toBeVisible();
    },
  },
  {
    name: 'Receipt', dialog: 'Receipt', focus: 'panel',
    open: async (page) => {
      await showTab(page, 'Book');
      await page.locator('[data-test="book-row"]').first().locator('[data-test="book-expense-receipt"]').click();
    },
  },
  {
    name: 'the N26 review', dialog: 'Import N26 files', focus: 'panel',
    open: async (page) => {
      await openWaysIn(page);
      await page.locator('[data-test="n26-file-input"]').setInputFiles([{ name: 'conferma.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') }]);
    },
  },
  {
    name: 'Add PayPal expenses', dialog: 'Add PayPal expenses', focus: 'panel',
    open: async (page) => {
      await openWaysIn(page);
      await page.locator('[data-test="payments-file"]').setInputFiles({ name: 'activity.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Name\n') });
    },
  },
  {
    name: 'Add payers', dialog: 'Add payers to your client book', focus: 'panel',
    open: async (page) => {
      await showTab(page, 'Clients');
      await page.locator('[data-test="clients-add-from-payments"]').click();
    },
  },
  {
    name: 'Check before export', dialog: 'Check before export', focus: 'panel',
    open: async (page) => {
      await showTab(page, 'Invoices');
      await page.locator('[data-test="export-all-csv"]').click();
    },
  },
  {
    name: 'Issuer profile', dialog: 'Issuer profile', focus: 'panel',
    open: async (page) => {
      await page.locator('[data-test="profile-edit"]:visible').first().click();
    },
  },
  {
    name: 'Save as preset', dialog: 'Save as preset', focus: 'data-test:book-preset-name',
    open: async (page) => {
      await showTab(page, 'Book');
      const change = page.locator('[data-test="book-change"]');
      await change.locator('summary').click();
      await expect(change.locator('[data-test="book-save-preset"]')).toBeEnabled();
      await change.locator('[data-test="book-save-preset"]').click();
    },
  },
];

for (const width of [390, 1440]) {
  test.describe(`#12303 dialog focus at ${width}px`, () => {
    test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    });

    for (const c of CASES) {
      test(`${c.name} opens with focus ${c.focus === 'panel' ? 'on its panel' : 'in its first field'}, never on the ✕`, async ({ page }) => {
        await open(page, newFake([101]));
        await c.open(page);
        const dialog = page.getByRole('dialog', { name: c.dialog });
        await expect(dialog.first()).toBeVisible();
        await expect.poll(() => focusOf(page)).toBe(c.focus);
        // Still there once everything has settled: nothing moves it to the ✕.
        await page.waitForTimeout(SLOW);
        expect(await focusOf(page)).toBe(c.focus);
      });
    }

    test('Receipt: after "Remove this receipt", focus is on "Attach receipt"', async ({ page }) => {
      await open(page, newFake([101]));
      await showTab(page, 'Book');
      await page.locator('[data-test="book-row"]').first().locator('[data-test="book-expense-receipt"]').click();
      await expect(page.locator('[data-test="receipt-preview"]')).toBeVisible();
      const remove = page.locator('[data-test="receipt-remove"]');
      await remove.click();
      await expect(remove).toHaveText('Remove this receipt');
      await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
      await remove.click();
      await expect(page.locator('[data-test="receipt-none"]')).toBeVisible();
      await expect.poll(() => focusOf(page)).toBe('data-test:receipt-attach');
      await expect(page.locator('[data-test="receipt-attach"]')).toHaveText('Attach receipt');
    });

    test('Receipt: after a receipt is attached, focus is on "Replace receipt"', async ({ page }) => {
      await open(page, newFake());
      await showTab(page, 'Book');
      await page.locator('[data-test="book-row"]').first().locator('[data-test="book-expense-receipt"]').click();
      await expect(page.locator('[data-test="receipt-none"]')).toBeVisible();
      // Ze pressed "Attach receipt", so focus is on it when the file comes.
      await page.locator('[data-test="receipt-attach"]').focus();
      await page.locator('[data-test="receipt-file-input"]').setInputFiles({ name: 'beleg.png', mimeType: 'image/png', buffer: PNG });
      await expect(page.locator('[data-test="receipt-preview"]')).toBeVisible();
      await expect.poll(() => focusOf(page)).toBe('data-test:receipt-attach');
      await expect(page.locator('[data-test="receipt-attach"]')).toHaveText('Replace receipt');
    });

    // The button ze pressed, or at 390 "Add or import" when the fold hides it.
    const returnTarget = async (page: Page, button: string) =>
      (await page.locator(`[data-test="${button}"]`).isVisible()) ? `data-test:${button}` : 'data-test:ways-in-summary';

    test('the N26 review closes itself and returns focus to "Import N26 files"', async ({ page }) => {
      await open(page);
      await openWaysIn(page);
      await page.locator('[data-test="n26-import"]').focus();
      await page.locator('[data-test="n26-file-input"]').setInputFiles([{ name: 'conferma.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') }]);
      await expect(page.locator('[data-test="n26-review"]')).toBeVisible();
      await page.locator('[data-test="n26-confirm"]').click();
      await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
      const target = await returnTarget(page, 'n26-import');
      if (width === 1440) expect(target).toBe('data-test:n26-import');
      await expect.poll(() => focusOf(page)).toBe(target);
      console.log(`ruling 5 at ${width}: focus on ${await focusOf(page)}`);
    });

    test('Add PayPal expenses closes itself and returns focus to "Import PayPal file"', async ({ page }) => {
      await open(page);
      await openWaysIn(page);
      await page.locator('[data-test="payments-import"]').focus();
      await page.locator('[data-test="payments-file"]').setInputFiles({ name: 'activity.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Name\n') });
      const review = page.locator('[data-test="paypal-expenses-review"]');
      await expect(review).toBeVisible();
      const row = review.locator('[data-test="expense-row"]').first();
      await row.locator('input[type="checkbox"]').check();
      await row.locator('[data-test="expense-row-category"]').click();
      await page.getByRole('option', { name: 'materials and supplies' }).click();
      await page.locator('[data-test="paypal-expenses-confirm"]').click();
      await expect(review).toBeHidden();
      const target = await returnTarget(page, 'payments-import');
      if (width === 1440) expect(target).toBe('data-test:payments-import');
      await expect.poll(() => focusOf(page)).toBe(target);
      console.log(`ruling 5 at ${width}: focus on ${await focusOf(page)}`);
    });

    test('a download keeps focus on its button: Client list, Bookkeeping report, Book entries', async ({ page }) => {
      await open(page);
      await showTab(page, 'Clients');
      for (const [tab, button] of [['Clients', 'export-clients-csv'], ['Book', 'book-report-csv'], ['Book', 'book-pdf']] as const) {
        if (tab === 'Book') await showTab(page, 'Book');
        const btn = page.locator(`[data-test="${button}"]`);
        await expect(btn).toBeEnabled();
        const download = page.waitForEvent('download');
        await btn.click();
        await download;
        await expect(btn).toBeEnabled();
        await expect.poll(() => focusOf(page), `after ${button}`).toBe(`data-test:${button}`);
      }
    });
  });
}

test.describe('#12303 ruling 6b: the hidden file inputs are not Tab stops', () => {
  test.skip(({ isMobile }) => isMobile, 'width set by this spec');

  test('at 1440, Tab goes from button to button and never stops on a file input', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page);
    for (const input of ['payments-file', 'n26-file-input']) {
      await expect(page.locator(`[data-test="${input}"]`)).toHaveAttribute('tabindex', '-1');
    }
    await page.locator('[data-test="manual-new"]').focus();
    const stops: string[] = [await focusOf(page)];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      stops.push(await focusOf(page));
    }
    expect(stops).toEqual(['data-test:manual-new', 'data-test:expense-new', 'data-test:payments-import', 'data-test:n26-import']);
  });
});
