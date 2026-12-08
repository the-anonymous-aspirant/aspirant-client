import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Transactions (system_3 #12317): a payment on a draft or on an issued
 *  invoice keeps its category, so its row offers no select. One muted line
 *  above the list says the rule, "Set category" skips those payments and
 *  counts them, and a change the server still refuses is said under its own
 *  row, in view. Every call is answered by an in-memory fake; a catch-all
 *  /api/ → 404 is registered FIRST so nothing reaches the live server.
 *  Invented records. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  invoices: Json[];
  requests: Array<{ method: string; path: string; body: string }>;
  // A PATCH of this payment is refused once with this code; `drafted` also
  // puts it on a draft, as another tab would have.
  refuse: Record<number, { code: string; message: string; drafted?: boolean }>;
}

const RULE = 'A payment on an invoice keeps its category. To change it, take it off its draft or delete the draft; an issued invoice has to be cancelled.';

const pay = (over: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: '', source: 'manual', entry: 'manual',
  client_id: null, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, note: '', created_at: '2026-11-10T09:00:00Z', ...over,
});

function newFake(): Fake {
  const payments = [
    pay({ id: 1, transaction_id: 'M-free', paid_on: '2026-11-12T00:00:00Z', sender_name: 'Nachbar Esempio', category: 'paid_work', gross_cents: 4000 }),
    pay({ id: 2, transaction_id: 'M-gift', paid_on: '2026-11-11T00:00:00Z', sender_name: 'Oma Esempio', category: 'gift', gross_cents: 5000 }),
    pay({ id: 5, transaction_id: 'M-cancelled', paid_on: '2026-11-05T00:00:00Z', sender_name: 'Laden Esempio', category: 'paid_work', client_id: 1, gross_cents: 9000, invoice: { id: 9, status: 'cancelled', invoice_number: '2026-009' } }),
    pay({ id: 3, transaction_id: 'PP-draft', source: 'paypal', entry: 'import', paid_on: '2026-11-09T00:00:00Z', sender_name: 'Atelier Ost', category: 'paid_work', client_id: 1, gross_cents: 12000, on_invoice: true, invoice: { id: 45, status: 'draft', invoice_number: null } }),
    pay({ id: 6, transaction_id: 'M-draft2', paid_on: '2026-11-08T00:00:00Z', sender_name: 'Galerie Nord', category: 'paid_work', client_id: 1, gross_cents: 30000, on_invoice: true, invoice: { id: 45, status: 'draft', invoice_number: null } }),
    pay({ id: 4, transaction_id: 'PP-issued', source: 'paypal', entry: 'import', paid_on: '2026-11-07T00:00:00Z', sender_name: 'Studio Süd', category: 'paid_work', client_id: 1, gross_cents: 80000, on_invoice: true, on_issued_invoice: true, invoice: { id: 7, status: 'issued', invoice_number: '2026-014' } }),
  ];
  return { payments, invoices: [], requests: [], refuse: {} };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path: path + url.search, body: req.postData() || '' });
    if (method === 'GET' && url.searchParams.get('removed')) return json(route, 200, { payments: [], expenses: [] });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 15 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: fake.invoices });
    const patch = path.match(/^\/invoicing\/payments\/(\d+)$/);
    if (patch && method === 'PATCH') {
      const id = Number(patch[1]);
      const record = fake.payments.find((r) => r.id === id);
      if (!record) return json(route, 404, { error: { code: 'not_found', message: 'not found' } });
      const refusal = fake.refuse[id];
      if (refusal) {
        delete fake.refuse[id];
        if (refusal.drafted) Object.assign(record, { on_invoice: true, invoice: { id: 46, status: 'draft', invoice_number: null } });
        return json(route, 409, { error: { code: refusal.code, message: refusal.message } });
      }
      Object.assign(record, JSON.parse(req.postData() || '{}'));
      return json(route, 200, { payment: record });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake, width = 1440): Promise<void> {
  await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
  await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

const row = (page: Page, txn: string) => page.locator(`[data-test="payment-row"][data-txn="${txn}"]:visible`);
const select = (page: Page, txn: string) => row(page, txn).locator('[data-test="payment-category"]');
const tick = (page: Page, txn: string) => row(page, txn).locator('[data-test="payment-select"]').getByRole('checkbox');
const patches = (fake: Fake) => fake.requests.filter((r) => r.method === 'PATCH').map((r) => ({ path: r.path, body: JSON.parse(r.body) }));
const rule = (page: Page) => page.locator('[data-test="category-rule"]');
const bulkError = (page: Page) => page.locator('[data-test="bulk-error"]');

async function setBulkCategory(page: Page, label: string): Promise<void> {
  await page.locator('[data-test="bulk-category"]').click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

test.describe('#12317 a payment on an invoice keeps its category, and the page says so where the rows are', () => {
  test('ruling 1 and 2: a drafted or issued payment reads its category as text, and the rule stands above the list', async ({ page }) => {
    await open(page, newFake());
    for (const txn of ['PP-draft', 'PP-issued']) {
      await expect(select(page, txn)).toHaveCount(0);
      await expect(row(page, txn).locator('[data-test="row-category"]')).toHaveText('Paid work');
    }
    // A free payment, and one whose invoice was cancelled, keep their select.
    for (const txn of ['M-free', 'M-gift', 'M-cancelled']) await expect(select(page, txn)).toHaveCount(1);

    await expect(rule(page)).toHaveText(RULE);
    await expect(rule(page)).toHaveClass(/muted/);
    // Directly above the list: above "Select all", below the filters.
    const ruleBox = (await rule(page).boundingBox())!;
    const allBox = (await page.locator('[data-test="select-all-shown"]').boundingBox())!;
    expect(ruleBox.y + ruleBox.height).toBeLessThanOrEqual(allBox.y + 1);
  });

  // The invoiced payments stay loaded and their month stays open: only the
  // filter hides them, so a line keyed on the month rather than on the shown
  // rows would still stand (plan review c86334 item 2).
  test('ruling 2: with the drafted and issued payments filtered out, the rule is absent', async ({ page }) => {
    await open(page, newFake());
    await expect(rule(page)).toBeVisible();
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: /^Not invoiced/ }).click();
    await expect(select(page, 'M-free')).toHaveCount(1);
    await expect(row(page, 'PP-draft')).toHaveCount(0);
    await expect(rule(page)).toHaveCount(0);
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: /^All invoice statuses/ }).click();
    await expect(rule(page)).toBeVisible();
  });

  // Ruling 5's edge is 640px. From 640 to 1023 the list is cards, and they
  // read the same as the table (plan review c86334 item 2).
  test('ruling 5: at 1024 the cards read a drafted payment\'s category as text, and the rule stands', async ({ page }) => {
    await open(page, newFake(), 1024);
    await expect
      .poll(() => page.locator('[data-test="payments-panel"] table').first().evaluate((el) => el.classList.contains('data-table--cards')))
      .toBe(true);
    await expect(select(page, 'PP-draft')).toHaveCount(0);
    await expect(row(page, 'PP-draft').locator('[data-test="row-category"]')).toHaveText('Paid work');
    await expect(select(page, 'M-free')).toBeVisible();
    await expect(rule(page)).toHaveText(RULE);
  });

  test('ruling 2: folding the month that holds them takes the rule away', async ({ page }) => {
    await open(page, newFake());
    await expect(rule(page)).toBeVisible();
    await page.locator('[data-test="ledger-group"][open] > [data-test="ledger-group-summary"]').first().click();
    await expect(rule(page)).toHaveCount(0);
  });

  // A payment on an issued invoice has no tick (§3.143), so Set category
  // meets only drafted ones.
  test('ruling 3: Set category over a mixed selection changes the free payments and counts the ones it left, which stay ticked', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await expect(tick(page, 'PP-issued')).toHaveCount(0);
    for (const txn of ['M-free', 'M-gift', 'PP-draft', 'M-draft2']) await tick(page, txn).check();
    await setBulkCategory(page, 'Other');

    await expect(bulkError(page)).toHaveText('2 of 4 were not changed: they are on an invoice.');
    await expect(bulkError(page)).toHaveAttribute('role', 'alert');
    expect(patches(fake)).toEqual([
      { path: '/invoicing/payments/1', body: { category: 'other' } },
      { path: '/invoicing/payments/2', body: { category: 'other' } },
    ]);
    await expect(tick(page, 'PP-draft')).toBeChecked();
    await expect(tick(page, 'M-draft2')).toBeChecked();
    await expect(tick(page, 'M-free')).not.toBeChecked();
    await expect(tick(page, 'M-gift')).not.toBeChecked();
    await expect(select(page, 'M-gift')).toContainText('Other');

    // One left: the line is singular.
    await tick(page, 'M-draft2').uncheck();
    await setBulkCategory(page, 'Gift');
    await expect(bulkError(page)).toHaveText('1 of 1 was not changed: it is on an invoice.');
  });

  test('review point 3: choosing Paid work, which they already have, skips them without a word', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    for (const txn of ['M-gift', 'PP-draft', 'M-draft2']) await tick(page, txn).check();
    await setBulkCategory(page, 'Paid work');

    await expect(select(page, 'M-gift')).toContainText('Paid work');
    expect(patches(fake)).toEqual([{ path: '/invoicing/payments/2', body: { category: 'paid_work' } }]);
    await expect(bulkError(page)).toHaveCount(0);
    for (const txn of ['M-gift', 'PP-draft', 'M-draft2']) await expect(tick(page, txn)).not.toBeChecked();
  });

  test('ruling 4: a change the server still refuses is said under its own row, in view, and goes when the list is filtered', async ({ page }) => {
    const fake = newFake();
    // The draft was made in another tab: the PATCH is refused, and the reload
    // finds the payment on it.
    fake.refuse[1] = { code: 'payment_on_draft', message: 'payment is on draft D-46; take it off the draft before changing its category', drafted: true };
    await open(page, fake);
    await select(page, 'M-free').click();
    await page.getByRole('option', { name: 'Gift', exact: true }).click();

    const refused = row(page, 'M-free').locator('[data-test="row-category-refused"]');
    await expect(refused).toHaveText('Not changed: this payment is on a draft invoice.');
    await expect(refused).toHaveAttribute('role', 'alert');
    await expect(page.locator('[data-test="payment-error"]')).toHaveCount(0);
    // The reload put it on the draft: its category is text now.
    await expect(row(page, 'M-free').locator('[data-test="row-category"]')).toHaveText('Paid work');

    // Inside the row's box, and in the window without scrolling.
    const lineBox = (await refused.boundingBox())!;
    const rowBox = (await row(page, 'M-free').boundingBox())!;
    expect(lineBox.y).toBeGreaterThanOrEqual(rowBox.y);
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 1);
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(900);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // A tick leaves it; a filter takes it away.
    await tick(page, 'M-gift').check();
    await expect(refused).toBeVisible();
    await page.locator('[data-test="invoice-filter"]').click();
    await page.getByRole('option', { name: /^Not invoiced/ }).click();
    await expect(page.locator('[data-test="row-category-refused"]')).toHaveCount(0);
  });

  // An invoice issued in another tab keeps the stale sentence, in ruling 4's
  // place (design ack c86333 item 2). The row's next write takes it away
  // (plan review c86356).
  test('ruling 4: any other refusal keeps its own sentence under the row, and the row\'s next change clears it', async ({ page }) => {
    const fake = newFake();
    fake.refuse[2] = { code: 'payment_on_issued_invoice', message: 'payment is on issued invoice 2026-015; cancel that invoice before changing it' };
    await open(page, fake);
    await select(page, 'M-gift').click();
    await page.getByRole('option', { name: 'Other', exact: true }).click();
    const refused = row(page, 'M-gift').locator('[data-test="row-category-refused"]');
    await expect(refused).toHaveText('This was changed since the page loaded. Reload the page to see it as it is now.');
    await expect(page.locator('[data-test="payment-error"]')).toHaveCount(0);

    await select(page, 'M-gift').click();
    await page.getByRole('option', { name: 'Other', exact: true }).click();
    await expect(select(page, 'M-gift')).toContainText('Other');
    await expect(page.locator('[data-test="row-category-refused"]')).toHaveCount(0);
  });

  test('review point 2: the Edit dialog reads a drafted or issued payment\'s Category as text, with the rule under it', async ({ page }) => {
    await open(page, newFake());
    for (const txn of ['PP-draft', 'PP-issued']) {
      await row(page, txn).locator('[data-test="payment-edit"]').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('[data-test="edit-category"]')).toHaveCount(0);
      await expect(dialog.locator('[data-test="edit-category-rule"]')).toHaveText(RULE);
      await dialog.getByRole('button', { name: /^(cancel|close)$/i }).first().click();
      await expect(dialog).toBeHidden();
    }
    // A free payment's dialog keeps its select.
    await row(page, 'M-free').locator('[data-test="payment-edit"]').click();
    await expect(page.getByRole('dialog').locator('[data-test="edit-category"]')).toHaveCount(1);
    await expect(page.getByRole('dialog').locator('[data-test="edit-category-rule"]')).toHaveCount(0);
  });

  test('ruling 5: at 390 nothing moves: the cards read as before and no rule line is drawn', async ({ page }) => {
    await open(page, newFake(), 390);
    await expect(page.locator('[data-test="payment-row"]:visible')).toHaveCount(6);
    await expect(page.locator('[data-test="payment-category"]:visible')).toHaveCount(0);
    await expect(rule(page)).toHaveCount(0);
  });
});
