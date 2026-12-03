import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';

/** system_3 #12811: Invoices' six date fields are the design system's
 *  AspDateInput (§3.184), under §3.173 unchanged.
 *  - Shape: each box is 34px, each label names its input, and the input takes
 *    the theme's color-scheme, so the browser's calendar button follows it.
 *  - The two dialogs' date refusals (§3.173 Decision 15's floor and ceiling)
 *    show once, at the field, through its error, with their exact words; the
 *    field is marked invalid and takes focus.
 *  - Both dialog forms carry novalidate (§3.184 Decision 4). Their Save sits
 *    outside the form and runs on click, and no button in the form submits
 *    it, so Enter in the date sends nothing and no browser bubble can show,
 *    as on main; Save then gives the page's own line at the field.
 *  Every call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered first, so nothing reaches a server. The records are invented. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  invoices: Json[];
  items?: Json[];
  requests: Array<{ method: string; path: string; body: string }>;
  // A refusal for the next hand-entered payment or expense.
  refuse?: Json;
}

const PROFILE = { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 };
const CATEGORIES = ['materials and supplies', 'travel', 'other'].map((name, i) => ({ id: i + 1, name, counts_as: name, builtin: true, created_at: '2026-01-01T00:00:00Z' }));

function newFake(): Fake {
  return {
    payments: [
      { id: 10, kind: 'incoming', transaction_id: 'TX1', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: '', note: 'Wandbild Juli', category: 'paid_work', client_id: 1 },
      { id: 11, kind: 'incoming', transaction_id: 'TX2', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', gross_cents: 12000, sender_name: 'Galerie Nord', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: 1 },
    ],
    invoices: [],
    requests: [],
  };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mockAll(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() || '';
    fake.requests.push({ method, path, body });

    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: PROFILE });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2', email: '', paypal_email: '' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/expense-categories' && method === 'GET') return json(route, 200, { categories: CATEGORIES });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/validation') return json(route, 200, { violations: [], warnings: [] });
    if (path === '/invoicing/book/selection' && method === 'GET') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if ((path === '/invoicing/payments/manual' || path === '/invoicing/expenses/manual') && method === 'POST') {
      if (fake.refuse) return json(route, 400, { error: fake.refuse });
      return json(route, 500, { error: { code: 'server_error', message: 'this spec saves nothing' } });
    }
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: fake.invoices.map((i) => ({ ...i, client_name: 'Galerie Nord' })) });
    if (path === '/invoicing/invoices' && method === 'POST') {
      const ids: number[] = JSON.parse(body).payment_ids;
      const ps = fake.payments.filter((p) => ids.includes(p.id));
      const total = ps.reduce((s, p) => s + p.gross_cents, 0);
      const inv = { id: 100, status: 'draft', client_id: 1, service_date_from: '2026-07-14T00:00:00Z', service_date_to: '2026-07-20T00:00:00Z', vat_rate_bp: 1900, currency: 'EUR', invoice_number: null, issue_date: null, total_cents: total };
      fake.invoices.push(inv);
      fake.items = ps.map((p, i) => ({ id: i + 1, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents }));
      const items = ps.map((p, i) => ({ id: i + 1, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents }));
      return json(route, 201, { invoice: inv, line_items: items, payments: ps, warnings: [] });
    }
    if (path === '/invoicing/invoices/100' && method === 'GET') {
      return json(route, 200, { invoice: fake.invoices[0], line_items: fake.items, payments: fake.payments, warnings: [] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake): Promise<void> {
  await mockAll(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

async function openPaymentDialog(page: Page): Promise<Locator> {
  await openWaysIn(page);
  await page.locator('[data-test="manual-new"]').click();
  const dialog = page.getByRole('dialog', { name: 'Enter payment by hand' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openExpenseDialog(page: Page): Promise<Locator> {
  await openWaysIn(page);
  await page.locator('[data-test="expense-new"]').click();
  const dialog = page.getByRole('dialog', { name: 'Enter expense by hand' });
  await expect(dialog).toBeVisible();
  return dialog;
}

// Below 640px Status and the issue dates sit behind "More filters" (system_3
// #12279 ruling 1); open it where it is drawn.
async function openMoreFilters(page: Page): Promise<void> {
  await page.locator('[data-test="more-filters"]').waitFor({ state: 'attached' });
  const door = page.locator('[data-test="more-filters-summary"]');
  if (await door.isVisible() && !(await page.locator('details.more-filters').evaluate((d) => (d as HTMLDetailsElement).open))) await door.click();
}

/** The line a field's input names with aria-describedby: its hint, or its
 *  error while it has one. */
async function describedBy(page: Page, input: Locator): Promise<Locator> {
  const id = await input.getAttribute('aria-describedby');
  expect(id, 'the input names its line').toBeTruthy();
  return page.locator(`[id="${id}"]`);
}

/** Reads each labelled field's shape into `found`, which the caller asserts
 *  once. */
async function readShape(scope: Page | Locator, labels: string[], theme: 'light' | 'dark', found: string[]): Promise<void> {
  for (const label of labels) {
    const input = scope.getByLabel(label, { exact: true });
    const n = await input.count();
    if (n !== 1) {
      found.push(`${label}: ${n} elements`);
      continue;
    }
    const got = await input.evaluate((el) => ({
      tag: el.tagName,
      type: (el as HTMLInputElement).type,
      box: (el.closest('.field__control') as HTMLElement | null)?.getBoundingClientRect().height ?? -1,
      scheme: getComputedStyle(el).colorScheme,
    }));
    if (got.tag !== 'INPUT' || got.type !== 'date') found.push(`${label}: the label names ${got.tag} ${got.type}`);
    if (got.box !== 34) found.push(`${label}: the box is ${got.box}px`);
    if ((got.scheme === 'dark') !== (theme === 'dark')) found.push(`${label}: color-scheme ${got.scheme}`);
  }
}

test.describe('#12811 Invoices\' dates are the shared date field', () => {
  // The widths are set here; the phone project would only repeat them.
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`their shape at ${width}px, ${theme} theme`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        const found: string[] = [];
        await open(page, newFake());

        let dialog = await openPaymentDialog(page);
        await readShape(dialog, ['Date received'], theme, found);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);

        dialog = await openExpenseDialog(page);
        await readShape(dialog, ['Date paid'], theme, found);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);

        await page.getByRole('checkbox', { name: 'Select TX1' }).check();
        await page.getByRole('checkbox', { name: 'Select TX2' }).check();
        await page.locator('[data-test="create-invoice"]').click();
        const editor = page.locator('[data-test="invoice-editor"][data-status="draft"]');
        await expect(editor).toBeVisible();
        await readShape(editor, ['Service date (from)', 'Service until (optional)'], theme, found);

        await page.goto('/member/personal/invoicing');
        await dismissMobileSidebarIfPresent(page);
        await page.getByRole('tab', { name: 'Invoices' }).click();
        await openMoreFilters(page);
        await readShape(page, ['Issued from', 'Issued until'], theme, found);

        expect(found).toEqual([]);
      });
    }
  }

  const dialogs = [
    { name: 'Enter payment', open: openPaymentDialog, label: 'Date received', save: 'manual-save', path: '/invoicing/payments/manual', future: 'This date is in the future. Enter the day the money was received.' },
    { name: 'Enter expense', open: openExpenseDialog, label: 'Date paid', save: 'expense-save', path: '/invoicing/expenses/manual', future: 'This date is in the future. Enter the day the expense was paid.' },
  ];

  for (const d of dialogs) {
    test(`${d.name}: the floor's refusal is said once, at the field, which takes focus`, async ({ page }) => {
      const fake = newFake();
      fake.refuse = { code: 'date_too_early', field: 'paid_on', limit: 2000, message: 'paid_on: must be 2000 or later' };
      await open(page, fake);
      const dialog = await d.open(page);
      const field = dialog.getByLabel(d.label, { exact: true });
      await field.fill('1999-12-31');
      await dialog.locator('[data-test="manual-amount"], [data-test="expense-amount"]').fill('45,00');
      await page.locator(`[data-test="${d.save}"]`).click();

      const words = 'Check the year. The date must be 2000 or later.';
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(await describedBy(page, field)).toHaveText(words);
      await expect(page.getByText(words, { exact: true })).toHaveCount(1);
      await expect(field).toBeFocused();
      expect(fake.requests.filter((r) => r.method === 'POST' && r.path === d.path)).toHaveLength(1);
    });

    test(`${d.name}: Enter in the date sends nothing; Save on a day after today gives the ceiling's refusal at the field`, async ({ page }) => {
      const fake = newFake();
      fake.refuse = { code: 'date_in_future', field: 'paid_on', message: 'paid_on: is in the future' };
      await open(page, fake);
      const dialog = await d.open(page);
      await expect(dialog.locator('form')).toHaveAttribute('novalidate', '');
      await dialog.locator('[data-test="manual-amount"], [data-test="expense-amount"]').fill('45,00');
      const field = dialog.getByLabel(d.label, { exact: true });
      // After the field's max (today). The fake answers with the server's
      // refusal, so the day needs no fixed clock.
      await field.fill('2099-01-01');
      await field.press('Enter');
      await expect(dialog).toBeVisible();
      await page.locator(`[data-test="${d.save}"]`).click();

      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(await describedBy(page, field)).toHaveText(d.future);
      await expect(page.getByText(d.future, { exact: true })).toHaveCount(1);
      await expect(field).toBeFocused();
      // One request: Save's. Enter sent none.
      expect(fake.requests.filter((r) => r.method === 'POST' && r.path === d.path)).toHaveLength(1);
    });
  }

  // novalidate also turns off the browser's check on the dialog's other
  // constrained field, "Email (optional)" (type="email"), which has no check
  // in the page: the server's refusal is said at that field instead.
  test('Enter payment: a malformed new client email is sent and refused at its field', async ({ page }) => {
    const fake = newFake();
    fake.refuse = { code: 'invalid_email', field: 'new_client_email', message: 'new_client_email: must be a valid address when given' };
    await open(page, fake);
    const dialog = await openPaymentDialog(page);
    await dialog.getByLabel('Date received', { exact: true }).fill('2026-07-14');
    await dialog.locator('[data-test="manual-amount"]').fill('350,00');
    await dialog.locator('[data-test="manual-payer"]').fill('Mara Esempio');
    const email = dialog.getByLabel('Email (optional)');
    await email.fill('mara');
    await page.locator('[data-test="manual-save"]').click();

    await expect.poll(() => fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/payments/manual').length).toBe(1);
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(await describedBy(page, email)).toHaveText('Not a valid email address.');
  });
});
