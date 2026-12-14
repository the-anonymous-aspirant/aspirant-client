import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** One payment, one door word, on every tab (system_3 #14322, UX walk
 *  2026-12-14 AM.2; design_conventions §3.173 Decision 51, §3.159 Decision 3
 *  as amended by #12308). A payment on an issued invoice cannot be edited, so
 *  its door reads "Open"; Transactions said so and the Book said "Edit". Both
 *  tabs now take the word from ledgerRows.js `doorWord`. A payment on no
 *  invoice and an expense keep "Edit". Every call is answered by an in-memory
 *  fake behind a catch-all /api/ → 404. Invented records only. */

type Json = Record<string, any>;
interface Fake { requests: Array<{ method: string; path: string }>; }

const PAYMENTS = [
  // On issued invoice 2026-014: read-only, so its door is "Open".
  {
    id: 1, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: 'PP-P1', paid_on: '2026-10-14T00:00:00Z',
    created_at: '2026-10-15T09:00:00Z', currency: 'EUR', gross_cents: 120000, sender_name: 'Galerie Nord Esempio',
    sender_email: 'pay@galerie.example.test', note: 'Mural', category: 'paid_work', client_id: 1,
    on_invoice: true, on_issued_invoice: true, invoice: { id: 7, status: 'issued', invoice_number: '2026-014' },
  },
  // On no invoice: editable, so "Edit".
  {
    id: 2, kind: 'incoming', entry: 'manual', source: 'manual', method: 'bank_transfer', reference: 'RE-17',
    transaction_id: 'M-p2', paid_on: '2026-10-03T00:00:00Z', created_at: '2026-10-04T09:00:00Z', currency: 'EUR',
    gross_cents: 45000, sender_name: 'Mara Esempio', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: 1,
    on_invoice: false, on_issued_invoice: false, invoice: null,
  },
];

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const EXPENSES = [
  {
    id: 101, source: 'n26', entry: 'import', transaction_id: 'N26-E1', paid_on: '2026-10-20T00:00:00Z',
    created_at: '2026-10-21T09:00:00Z', currency: 'EUR', amount_cents: 123499, reference: 'Colorificio Esempio',
    note: 'Pagamento con carta', category: 'materials and supplies', client_id: null,
  },
];

const INVOICES = [
  {
    id: 7, status: 'issued', client_id: 1, client_name: 'Galerie Nord Esempio', invoice_number: '2026-014', number: 14,
    issue_date: '2026-10-21T00:00:00Z', service_date_from: '2026-10-14T00:00:00Z', service_date_to: '2026-10-14T00:00:00Z',
    vat_rate_bp: 0, total_cents: 120000, currency: 'EUR',
  },
  {
    id: 12, status: 'draft', client_id: 1, client_name: 'Galerie Nord Esempio', invoice_number: null, number: null,
    issue_date: null, service_date_from: '2026-10-03T00:00:00Z', service_date_to: '2026-10-03T00:00:00Z', vat_rate_bp: 0,
    total_cents: 45000, currency: 'EUR',
  },
];

const client = (over: Json) => ({
  address: '', email: '', paypal_email: '', notes: '', phone: '', instagram_url: '', telegram_url: '',
  created_at: '2026-07-01T08:00:00Z', updated_at: '2026-07-01T08:00:00Z', ...over,
});

const CLIENTS = [
  client({
    id: 1, name: 'Galerie Nord Esempio', address: 'Nordweg 2\n13353 Berlin', email: 'info@galerie.example.test',
    paypal_email: 'pay@galerie.example.test', phone: '+49 30 1234567', instagram_url: 'https://www.instagram.com/galerie.nord/',
    notes: 'Pays within a week.',
  }),
  // A look-alike pair, so the card carries a review flag with its own button.
  client({ id: 2, name: 'Renée Fittizio' }),
  client({ id: 3, name: 'Renee Carla Fittizio' }),
];

async function mock(page: Page): Promise<Fake> {
  const fake: Fake = { requests: [] };
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', phone: '', instagram_url: '', telegram_url: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 15 } });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: CLIENTS });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: PAYMENTS });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: EXPENSES });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: ['materials and supplies', 'travel', 'other'].map((name, i) => ({ id: i + 1, name, counts_as: name, created_at: '2026-01-01T00:00:00Z' })) });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'everything', changed: false, income: ['paid_work', 'gift', 'loan', 'refund', 'other', 'uncategorised'], expense_all: true, expense: [] }, presets: [{ id: 'everything', name: 'Everything', builtin: true, income: ['paid_work', 'gift', 'loan', 'refund', 'other', 'uncategorised'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: INVOICES });
    const inv = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (inv && method === 'GET') {
      const invoice = INVOICES.find((i) => i.id === Number(inv[1]))!;
      return json(route, 200, { invoice, client_name: invoice.client_name, line_items: [{ id: 1, position: 1, description: 'Mural', quantity_milli: 1000, unit_price_cents: invoice.total_cents, line_total_cents: invoice.total_cents }], payments: [], warnings: [] });
    }
    // No receipt is attached: the dialog opens on its empty state.
    if (/^\/invoicing\/expenses\/\d+\/receipt$/.test(path)) return json(route, 404, { error: { code: 'not_found', message: 'No receipt is attached' } });
    if (/^\/invoicing\/clients\/\d+\/stats$/.test(path)) return json(route, 200, { stats: { invoice_count: 0, payment_count: 0, totals: [] } });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  return fake;
}

async function open(page: Page, width: number): Promise<Fake> {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const fake = await mock(page);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  return fake;
}

const dialog = (page: Page) => page.getByRole('dialog');
const book = (page: Page, key: string) => page.locator(`[data-test="book-row"][data-row-key="${key}"]`);
const txn = (page: Page, id: string) => page.locator(`[data-test="payment-row"][data-txn="${id}"]`);

for (const width of [390, 1440]) {
  test.describe(`#14322 at ${width}px: the Book names a payment's door as Transactions does`, () => {
    test.skip(({ isMobile }) => isMobile, 'widths are set here');
    const narrow = width === 390;

    test('an issued payment reads Open on both tabs; a payment on no invoice and an expense read Edit', async ({ page }) => {
      await open(page, width);
      // Transactions: the reference the Book must match.
      const tDoor = (id: string) => txn(page, id).locator(narrow ? '[data-test="card-door"]' : '[data-test="payment-edit"]');
      await expect(tDoor('PP-P1')).toHaveText('Open');
      await expect(tDoor('M-p2')).toHaveText('Edit');

      await page.getByRole('tab', { name: 'Book', exact: true }).click();
      const bDoor = (key: string) => book(page, key).locator(narrow ? '[data-test="card-door"]' : '[data-test="book-row-edit"]');
      await expect(bDoor('p1')).toHaveText('Open');
      await expect(bDoor('p2')).toHaveText('Edit');
      await expect(bDoor('e101')).toHaveText('Edit');
      if (narrow) {
        // The card's spoken name carries the same word.
        await expect(book(page, 'p1').locator('[data-test="card-body"]')).toHaveAttribute('aria-label', /^Open payment for /);
        await expect(book(page, 'p2').locator('[data-test="card-body"]')).toHaveAttribute('aria-label', /^Edit payment for /);
        await expect(book(page, 'e101').locator('[data-test="card-body"]')).toHaveAttribute('aria-label', /^Edit expense for /);
      }
    });

    test("the Book's Open opens the same dialog as Transactions' Open", async ({ page }) => {
      await open(page, width);
      const tPress = narrow ? txn(page, 'PP-P1').locator('[data-test="row-who"]') : txn(page, 'PP-P1').locator('[data-test="payment-edit"]');
      await tPress.click();
      await expect(dialog(page)).toBeVisible();
      const fromTransactions = (await dialog(page).locator('h1, h2, h3').first().textContent())!.trim();
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);

      await page.getByRole('tab', { name: 'Book', exact: true }).click();
      await (narrow ? book(page, 'p1').locator('[data-test="card-body"]') : book(page, 'p1').locator('[data-test="book-row-edit"]')).click();
      await expect(dialog(page)).toBeVisible();
      await expect(dialog(page).locator('h1, h2, h3').first()).toHaveText(fromTransactions);
    });
  });
}
