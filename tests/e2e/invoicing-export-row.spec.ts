import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** The Invoices tab's three export buttons share a top edge wherever they
 *  share a line (system_3 #13899, operator c88573 on #13147). The merged
 *  PDF's Format and Size stay directly above its button (design ack c83384
 *  1), on a row of their own, so they no longer push that button one select
 *  lower than "Invoice list (CSV)" and "Invoice list (PDF)". Where the
 *  columns wrap, a line with no selects on it gets no space above it.
 *
 *  Every call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered FIRST, so nothing reaches a server. Invented records. */

type Json = Record<string, any>;

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const invoice = (id: number, status: string, number: string) => ({
  id, status, client_id: 1, client_name: 'Galerie Nord', invoice_number: number, number: id,
  issue_date: '2026-07-02T00:00:00Z', service_date_from: '2026-07-01T00:00:00Z', service_date_to: '2026-07-01T00:00:00Z',
  vat_rate_bp: 0, total_cents: 35000, currency: 'EUR', payment_ids: [],
});

const INVOICES = [invoice(3, 'issued', '2026-003'), invoice(2, 'cancelled', '2026-002')];

async function mock(page: Page): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    if (method !== 'GET') return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 4 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin' }] });
    if (path === '/invoicing/payments') return json(route, 200, { payments: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/invoices') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: INVOICES.filter((i) => !status || i.status === status) });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function openInvoices(page: Page, theme: 'light' | 'dark', width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
  await mock(page);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Invoices', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(at(page, 'export-csv-scope')).not.toBeEmpty();
}

const at = (page: Page, test: string) => page.locator(`[data-test="${test}"]`);

async function choose(page: Page, select: 'Format' | 'Size', option: string) {
  await at(page, 'merged-format').getByRole('combobox', { name: select }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(at(page, 'merged-format').getByRole('combobox', { name: select })).toContainText(option);
}

async function box(l: Locator) {
  const b = await l.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left };
  });
  return b;
}

const BUTTONS = ['export-all-csv', 'export-zip', 'download-merged'];
const CAPTIONS = ['export-csv-scope', 'export-zip-scope', 'export-merged-scope'];

// Equal within the ruling's ±1px.
const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} vs ${b}`).toBeLessThanOrEqual(1);

async function selectsAboveMerged(page: Page) {
  const format = await box(at(page, 'merged-format').getByRole('combobox', { name: 'Format' }));
  const merged = await box(at(page, 'download-merged'));
  expect(format.bottom, 'Format select ends above the merged button').toBeLessThan(merged.top);
  // Directly above: nothing else between them (the old gap, a few px).
  expect(merged.top - format.bottom, 'Format select directly above the merged button').toBeLessThan(24);
  near(format.left, merged.left, 'Format select left edge vs merged button left edge');
}

test.describe('#13899 the three export buttons on one line', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const chosen of ['PNG + 200 KB', 'PDF'] as const) {
      test(`1440×900 ${theme}, ${chosen}: buttons and captions share their tops, the selects sit over the third`, async ({ page }) => {
        await openInvoices(page, theme, 1440, 900);
        if (chosen === 'PDF') {
          await expect(at(page, 'merged-format').getByRole('combobox', { name: 'Format' })).toContainText('PDF');
          await expect(at(page, 'merged-format').getByRole('combobox', { name: 'Size' })).toHaveCount(0);
        } else {
          await choose(page, 'Format', 'PNG');
          await choose(page, 'Size', '200 KB');
        }
        const buttons = await Promise.all(BUTTONS.map((t) => box(at(page, t))));
        // One line of three: the check is meaningless if they wrapped.
        expect(buttons[1].left).toBeGreaterThan(buttons[0].left);
        expect(buttons[2].left).toBeGreaterThan(buttons[1].left);
        near(buttons[1].top, buttons[0].top, 'ZIP button top vs CSV button top');
        near(buttons[2].top, buttons[0].top, 'merged button top vs CSV button top');
        await selectsAboveMerged(page);
        const captions = await Promise.all(CAPTIONS.map((t) => box(at(page, t))));
        near(captions[1].top, captions[0].top, 'ZIP caption top vs CSV caption top');
        near(captions[2].top, captions[0].top, 'merged caption top vs CSV caption top');
      });
    }
  }

  test('390×844 light, one column: no space above the CSV button, the selects over the merged one', async ({ page }) => {
    await openInvoices(page, 'light', 390, 844);
    await choose(page, 'Format', 'PNG');
    const exports = await box(page.locator('.exports'));
    const csv = await box(at(page, 'export-all-csv'));
    const zip = await box(at(page, 'export-zip'));
    expect(zip.top, 'one column: ZIP below CSV').toBeGreaterThan(csv.top);
    near(csv.top, exports.top, 'CSV button top vs .exports top');
    await selectsAboveMerged(page);
  });

  // 1000px: the content column holds two 20rem tracks but not three.
  test('1000×900 light, two columns: CSV and PDF share a top, no space above them', async ({ page }) => {
    await openInvoices(page, 'light', 1000, 900);
    await choose(page, 'Format', 'PNG');
    const exports = await box(page.locator('.exports'));
    const [csv, zip, merged] = await Promise.all(BUTTONS.map((t) => box(at(page, t))));
    expect(zip.left, 'two columns: ZIP beside CSV').toBeGreaterThan(csv.left);
    expect(merged.top, 'two columns: the merged button on the next line').toBeGreaterThan(csv.top);
    near(merged.left, csv.left, 'merged button starts the next line');
    near(zip.top, csv.top, 'ZIP button top vs CSV button top');
    near(csv.top, exports.top, 'CSV button top vs .exports top');
    await selectsAboveMerged(page);
  });
});
