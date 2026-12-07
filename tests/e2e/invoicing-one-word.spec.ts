import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { BUILTIN_CATEGORY_NAMES, categoryDisplay } from '../../src/components/invoicing/expenseCategories.js';

/** One word per thing across the four tabs (system_3 #12288, D5). Each tab
 *  is opened in the states the review's walk captured, and its rendered
 *  text and accessible names are searched for the words the table retires:
 *  "tick" for the state of a selection, "state" for an invoice's status,
 *  "row" for a transaction, and Money in, Money out, Income and Expenses for
 *  the Book's two directions. Invented records; an in-memory fake behind a
 *  catch-all 404. */

type Json = Record<string, any>;

const pay = (o: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: 'bank_transfer', note: '',
  client_id: 1, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, created_at: '2026-10-01T09:00:00Z',
  source: 'manual', entry: 'manual', category: 'paid_work', ...o,
});
const spend = (o: Json): Json => ({ currency: 'EUR', client_id: null, reference: '', payee: '', note: '', removed_at: null, created_at: '2026-10-01T09:00:00Z', source: 'manual', entry: 'manual', has_receipt: true, ...o });
const cat = (id: number, name: string, builtin = true) => ({ id, name, counts_as: builtin ? name : 'other', builtin, removed_at: null, created_at: '2026-01-01T00:00:00Z' });

const fake = () => ({
  payments: [
    pay({ id: 1, transaction_id: 'M-1', paid_on: '2026-10-22T00:00:00Z', sender_name: 'Galerie Nord', note: 'Mural', gross_cents: 35000 }),
    pay({ id: 2, transaction_id: 'M-2', paid_on: '2026-10-18T00:00:00Z', sender_name: 'Mara Esempio', note: 'Logo', gross_cents: 8500 }),
    pay({ id: 3, transaction_id: 'M-3', paid_on: '2026-09-14T00:00:00Z', sender_name: 'Atelier Ost', note: 'Poster', gross_cents: 12000, on_invoice: true, on_issued_invoice: true, invoice: { id: 12, status: 'issued', invoice_number: '2026-012' } }),
    pay({ id: 4, transaction_id: 'M-4', paid_on: '2026-08-08T00:00:00Z', sender_name: 'Sören Strauß', note: 'Old', gross_cents: 2000, removed_at: '2026-11-20T08:00:00Z' }),
  ],
  expenses: [
    spend({ id: 101, transaction_id: 'M-E1', paid_on: '2026-10-16T00:00:00Z', payee: 'Farbenhaus', note: 'Paint', amount_cents: 4599, category: 'materials and supplies' }),
    spend({ id: 102, transaction_id: 'M-E2', paid_on: '2026-10-02T00:00:00Z', payee: 'Bahn Beispiel', note: 'Ticket', amount_cents: 3900, category: 'travel' }),
  ],
  invoices: [
    { id: 12, status: 'issued', client_id: 1, client_name: 'Atelier Ost', invoice_number: '2026-012', number: '2026-012', issue_date: '2026-09-20T00:00:00Z', service_date_from: '2026-09-14T00:00:00Z', service_date_to: '2026-09-14T00:00:00Z', vat_rate_bp: 0, total_cents: 12000, currency: 'EUR', payment_ids: [3] },
    { id: 13, status: 'issued', client_id: 1, client_name: 'Galerie Nord', invoice_number: '2026-013', number: '2026-013', issue_date: '2026-10-23T00:00:00Z', service_date_from: '2026-10-22T00:00:00Z', service_date_to: '2026-10-22T00:00:00Z', vat_rate_bp: 0, total_cents: 35000, currency: 'EUR', payment_ids: [] },
  ],
  categories: [cat(1, 'materials and supplies'), cat(2, 'travel'), cat(3, 'other'), cat(4, 'Zines', false), cat(9, 'private')],
  categoryReads: 0,
  // While set, a categories read waits on it: the page as it is before the
  // list arrives.
  categoryHold: null as Promise<void> | null,
});

const json = (route: Route, status: number, body: Json) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page, size: { width: number; height: number }, hold: Promise<void> | null = null) {
  const f = fake();
  f.categoryHold = hold;
  await page.setViewportSize(size);
  await page.clock.setFixedTime(new Date('2026-11-25T10:00:00Z'));
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api/, '');
    const removed = url.searchParams.get('removed') === 'true';
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Nordweg 2', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 14 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2' }, { id: 2, name: 'Atelier Ost', address: 'Ostweg 3' }] });
    if (path === '/invoicing/payments') return json(route, 200, { payments: f.payments.filter((p) => !!p.removed_at === removed) });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: f.expenses.filter((e) => !!e.removed_at === removed) });
    if (path === '/invoicing/expense-categories') {
      f.categoryReads += 1;
      if (f.categoryHold) await f.categoryHold;
      return json(route, 200, { categories: f.categories });
    }
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/invoices') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: f.invoices.filter((i) => !status || i.status === status) });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payment-row"]').first()).toBeVisible();
  return f;
}

// What the page says, as text and as accessible names.
const said = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    const names = [...main.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label'));
    return [(main as HTMLElement).innerText, ...names].join('\n');
  });

const EVERYWHERE: Array<[string, RegExp]> = [
  ['tick', /\btick(?:ed|s)?\b/i],
  ['invoice state', /\binvoice states?\b/i],
  ['Money in / Money out', /\bmoney in\b(?! and out)|\bmoney out\b/i],
  ['Income vs expenses', /\bincome vs\b/i],
];
const TRANSACTIONS: Array<[string, RegExp]> = [['row', /\brows?\b/i]];
const BOOK: Array<[string, RegExp]> = [['Income / Expenses as a direction', /\bIncome\b|\bExpenses\b/]];

// Each retired word found, with the text around it.
function retired(text: string, words: Array<[string, RegExp]>) {
  return words.flatMap(([name, re]) => {
    const at = text.search(re);
    return at < 0 ? [] : [`${name}: …${text.slice(Math.max(0, at - 40), at + 40)}…`];
  });
}

for (const size of [{ label: '390', width: 390, height: 844 }, { label: '1440', width: 1440, height: 900 }]) {
  test.describe(`#12288 one word per thing, at ${size.label}`, () => {
    test('Transactions: at rest, with one and three selected, Remove armed, and the removed view', async ({ page }) => {
      await open(page, size);
      expect(retired(await said(page), [...EVERYWHERE, ...TRANSACTIONS]), 'at rest').toEqual([]);
      await expect(page.locator('[data-test="removed-show"]')).toHaveText('Show 1 removed transaction');

      const tick = (txn: string) => page.locator(`[data-txn="${txn}"] [data-test="payment-select"]`).getByRole('checkbox').check();
      await tick('M-1');
      expect(retired(await said(page), [...EVERYWHERE, ...TRANSACTIONS]), 'one selected').toEqual([]);
      await tick('M-2');
      await tick('M-E1');
      const remove = page.locator('[data-test="bulk-remove"]');
      await remove.click();
      await expect(remove).toHaveText('Remove 3 transactions');
      expect(retired(await said(page), [...EVERYWHERE, ...TRANSACTIONS]), 'three selected, Remove armed').toEqual([]);
      await page.keyboard.press('Escape');

      await page.waitForTimeout(700); // a press within 600 ms of arming is not taken anywhere (system_3 #12313)
      await page.locator('[data-test="removed-show"]').click();
      const view = page.locator('[data-test="removed-view"]');
      await expect(view.getByRole('heading', { name: 'Removed transactions' })).toBeVisible();
      expect(retired(await said(page), [...EVERYWHERE, ...TRANSACTIONS]), 'the removed view').toEqual([]);
    });

    test('Invoices: at rest and with an issued invoice selected for the PDF', async ({ page }) => {
      await open(page, size);
      await page.getByRole('tab', { name: 'Invoices' }).click();
      await expect(page.locator('[data-test="invoice-row"]').first()).toBeVisible();
      expect(retired(await said(page), EVERYWHERE), 'at rest').toEqual([]);
      await expect(page.locator('[data-test="export-merged-scope"]')).toHaveText('Select issued invoices in the list to get them in one PDF.');
      await page.locator('[data-test="invoice-select"]').first().getByRole('checkbox').check();
      await expect(page.locator('[data-test="export-merged-scope"]')).toHaveText('1 selected invoice in one PDF.');
      expect(retired(await said(page), EVERYWHERE), 'one selected').toEqual([]);
    });

    test('the Book: at rest and with "Change what counts" open; starters show with a capital, in one order, Private last', async ({ page }) => {
      await open(page, size);
      await page.getByRole('tab', { name: 'Book', exact: true }).click();
      await expect(page.locator('[data-test="book-row"]').first()).toBeVisible();
      await expect(page.getByRole('heading', { name: 'In and out per month' })).toBeVisible();
      expect(retired(await said(page), [...EVERYWHERE, ...BOOK]), 'at rest').toEqual([]);
      await page.locator('[data-test="book-change-summary"]').click();
      await expect(page.locator('[data-test="book-ticks-in"] legend')).toHaveText('In');
      await expect(page.locator('[data-test="book-ticks-out"] legend')).toHaveText('Out');
      const out = page.locator('[data-test="book-tick-out"]');
      await expect(out).toHaveText(['Materials and supplies', 'Other', 'Travel', 'Zines']);
      expect(retired(await said(page), [...EVERYWHERE, ...BOOK]), '"Change what counts" open').toEqual([]);
    });

    test('Clients: at rest', async ({ page }) => {
      await open(page, size);
      await page.getByRole('tab', { name: 'Clients' }).click();
      await expect(page.getByText('Galerie Nord').first()).toBeVisible();
      expect(retired(await said(page), EVERYWHERE), 'at rest').toEqual([]);
    });
  });
}

// The server's built-in rule, mirrored (design_agent c77170 on #12288): a
// change to the eleven names is a reviewed change to this list.
test.describe('#12288 a starter category shows its capital before the list is read', () => {
  test('the mirror is the server\'s eleven names, matched exactly; once read, the list decides', () => {
    expect([...BUILTIN_CATEGORY_NAMES]).toEqual([
      'materials and supplies', 'studio rent and energy', 'insurance and fees', 'advertising', 'travel',
      'office and postage', 'phone and internet', 'advice', 'training', 'other', 'private',
    ]);
    // Before the list: the mirror, exact as the server's match.
    expect(categoryDisplay('travel', [])).toBe('Travel');
    expect(categoryDisplay('private', null)).toBe('Private');
    expect(categoryDisplay('Zines', [])).toBe('Zines');
    expect(categoryDisplay('TRAVEL', [])).toBe('TRAVEL');
    expect(categoryDisplay('', [])).toBe('');
    // After it: the row's builtin, even where the mirror would say otherwise.
    const listed = [cat(2, 'travel', false), cat(4, 'zines', true)];
    expect(categoryDisplay('travel', listed)).toBe('travel');
    expect(categoryDisplay('zines', listed)).toBe('Zines');
  });

  for (const size of [{ label: '390', width: 390, height: 844 }, { label: '1440', width: 1440, height: 900 }]) {
    test(`at ${size.label}: Transactions and the Book show "Travel" before the list arrives, and after`, async ({ page }) => {
      // The Book reads its list when it opens (#12283); held here, so what
      // shows is the mirror's.
      let release = () => {};
      const held = new Promise<void>((r) => { release = r; });
      const f = await open(page, size, held);
      const ticket = page.locator('[data-txn="M-E2"]');
      await expect(ticket).toContainText('Travel');
      await expect(ticket).not.toContainText('travel');
      await page.getByRole('tab', { name: 'Book', exact: true }).click();
      const bookRow = page.locator('[data-test="book-row"]').filter({ hasText: 'Bahn Beispiel' });
      await expect(bookRow).toContainText('Travel');
      await expect(bookRow).not.toContainText('travel');
      await expect.poll(() => f.categoryReads, 'the Book has asked for its list').toBeGreaterThan(0);

      // The list arrives and marks travel a starter: the capital stays.
      const listed = page.waitForResponse((r) => r.url().includes('/invoicing/expense-categories'));
      release();
      await listed;
      await expect(bookRow).toContainText('Travel');
      await expect(bookRow).not.toContainText('travel');
    });
  }
});
