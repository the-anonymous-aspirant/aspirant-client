import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** An act that takes a row out of a list is answered in the row's place
 *  (system_3 #12301): a removed transaction leaves "Removed: …" with a
 *  Restore; the removed view says "Restored to …" or the delete sentence; a
 *  deleted draft says so on the Invoices list; a saved row that moved says
 *  where it went. The line takes focus itself, is status and never red, and
 *  is gone once ze leaves the tab. Invented records; an in-memory fake
 *  behind a catch-all 404. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  expenses: Json[];
  invoices: Json[];
  // A restore the server refuses for this table, as it does for a row that is
  // no longer removed.
  refuseRestore?: Json;
  requests: Array<{ method: string; path: string; body: string }>;
}

const pay = (o: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: 'bank_transfer', note: '',
  client_id: 1, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, created_at: '2026-10-01T09:00:00Z',
  source: 'manual', entry: 'manual', category: 'paid_work', ...o,
});
const spend = (o: Json): Json => ({ currency: 'EUR', client_id: null, reference: '', payee: '', note: '', removed_at: null, created_at: '2026-10-01T09:00:00Z', source: 'manual', entry: 'manual', category: 'travel', ...o });

const newFake = (): Fake => ({
  payments: [
    pay({ id: 1, transaction_id: 'M-1', paid_on: '2026-10-22T00:00:00Z', sender_name: 'Galerie Nord', note: 'Mural', gross_cents: 35000 }),
    pay({ id: 2, transaction_id: 'M-2', paid_on: '2026-10-18T00:00:00Z', sender_name: 'Sören Strauß', note: 'Portrait', gross_cents: 8500 }),
    pay({ id: 3, transaction_id: 'M-3', paid_on: '2026-10-14T00:00:00Z', sender_name: 'Atelier Ost', note: 'Poster', gross_cents: 12000, on_invoice: true, invoice: { id: 12, status: 'draft', invoice_number: null } }),
    pay({ id: 4, transaction_id: 'M-4', paid_on: '2026-10-08T00:00:00Z', sender_name: 'Mara Esempio', note: 'Logo', gross_cents: 20000 }),
  ],
  expenses: [spend({ id: 101, transaction_id: 'M-E1', paid_on: '2026-10-16T00:00:00Z', payee: 'Farbenhaus', note: 'Paint', amount_cents: 4599 })],
  invoices: [
    { id: 12, status: 'draft', client_id: 1, client_name: 'Atelier Ost', invoice_number: null, number: null, issue_date: null, service_date_from: '2026-10-14T00:00:00Z', service_date_to: '2026-10-14T00:00:00Z', vat_rate_bp: 0, total_cents: 12000, currency: 'EUR', payment_ids: [3] },
    { id: 13, status: 'draft', client_id: 1, client_name: 'Galerie Nord', invoice_number: null, number: null, issue_date: null, service_date_from: '2026-10-22T00:00:00Z', service_date_to: '2026-10-22T00:00:00Z', vat_rate_bp: 0, total_cents: 0, currency: 'EUR', payment_ids: [] },
  ],
  requests: [],
});

const json = (route: Route, status: number, body: Json) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const REMOVED_AT = '2026-11-25T08:00:00Z';

async function mock(page: Page, fake: Fake) {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    if (method !== 'GET') fake.requests.push({ method, path, body: req.postData() || '' });
    const removed = url.searchParams.get('removed') === 'true';
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 15 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments.filter((p) => !!p.removed_at === removed) });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses.filter((e) => !!e.removed_at === removed) });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [] });
    if (path === '/invoicing/invoices' && method === 'GET') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: fake.invoices.filter((i) => !status || i.status === status) });
    }
    const table = (name: string) => (name === 'payments' ? fake.payments : fake.expenses);
    let m = path.match(/^\/invoicing\/(payments|expenses)\/(\d+)\/remove$/);
    if (m && method === 'POST') {
      table(m[1]).find((r) => r.id === Number(m![2]))!.removed_at = REMOVED_AT;
      return json(route, 200, { removed: 1 });
    }
    m = path.match(/^\/invoicing\/(payments|expenses)\/(remove|restore|purge)$/);
    if (m && method === 'POST') {
      const ids: number[] = JSON.parse(req.postData() || '{}').ids || [];
      if (m[2] === 'restore' && fake.refuseRestore) return json(route, 409, fake.refuseRestore);
      const list = table(m[1]);
      for (const id of ids) {
        const i = list.findIndex((r) => r.id === id);
        if (m[2] === 'remove') list[i].removed_at = REMOVED_AT;
        else if (m[2] === 'restore') list[i].removed_at = null;
        else list.splice(i, 1);
      }
      return json(route, 200, { action: m[2], ids });
    }
    m = path.match(/^\/invoicing\/(payments|expenses)\/(\d+)$/);
    if (m && method === 'PATCH') {
      const r = table(m[1]).find((x) => x.id === Number(m![2]))!;
      Object.assign(r, JSON.parse(req.postData() || '{}'));
      return json(route, 200, m[1] === 'payments' ? { payment: r } : { expense: r });
    }
    m = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (m) {
      const inv = fake.invoices.find((i) => i.id === Number(m![1]));
      if (!inv) return json(route, 404, { error: { code: 'not_found', message: 'Invoice not found' } });
      if (method === 'DELETE') {
        fake.invoices = fake.invoices.filter((i) => i !== inv);
        for (const p of fake.payments) if (inv.payment_ids.includes(p.id)) Object.assign(p, { on_invoice: false, invoice: null });
        return json(route, 200, { deleted: true });
      }
      const payments = fake.payments.filter((p) => inv.payment_ids.includes(p.id));
      return json(route, 200, {
        invoice: inv,
        line_items: payments.map((p, i) => ({ id: inv.id * 100 + i, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents })),
        payments,
        warnings: [],
        client_name: inv.client_name,
        restorable_payment_ids: [],
      });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

const SIZES = [
  { label: '390', width: 390, height: 844 },
  { label: '1440', width: 1440, height: 900 },
];

async function open(page: Page, fake: Fake, size: { width: number; height: number }) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payment-row"]').first()).toBeVisible();
}

const narrowOf = (page: Page) => page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);
const rowOf = (page: Page, txn: string) => page.locator(`[data-test="payment-row"][data-txn="${txn}"], [data-test="expense-row"][data-txn="${txn}"]`);
const lineFor = (page: Page, key: string) => page.locator(`[data-test="payment-line"][data-line-for="${key}"] [data-test="row-line"]`);
const order = (page: Page) =>
  page.locator('[data-test="payment-row"], [data-test="expense-row"], [data-test="payment-line"]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-txn') || `line:${el.getAttribute('data-line-for')}`),
  );

async function openEdit(page: Page, txn: string, name = 'Edit payment') {
  const row = rowOf(page, txn);
  if (await narrowOf(page)) await row.locator('[data-test="row-who"]').click();
  else await row.locator('[data-test="payment-edit"], [data-test="expense-edit"]').click();
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function removeInDialog(page: Page, txn: string) {
  const dialog = await openEdit(page, txn);
  const remove = dialog.locator('[data-test="edit-remove"]');
  await remove.click();
  await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
  await remove.click();
  await expect(dialog).toBeHidden();
}

test.describe('#12301 a removed transaction leaves a line where it stood', () => {
  for (const size of SIZES) {
    test(`at ${size.label}: Remove in the dialog leaves the line in place, in view and focused; Restore is the next stop`, async ({ page }) => {
      const fake = newFake();
      await open(page, fake, size);
      await removeInDialog(page, 'M-2');
      const line = lineFor(page, 'p2');
      await expect(line.locator('[data-test="row-line-text"]')).toHaveText('Removed: Sören Strauß, €85.00');
      await expect(line).toHaveAttribute('role', 'status');
      await expect(line).toBeFocused();
      await expect(line).toBeInViewport();
      // Where the row stood, between its neighbours.
      expect(await order(page)).toEqual(['M-1', 'line:p2', 'M-E1', 'M-3', 'M-4']);
      // A line is not a row: the month counts four, and Select all four.
      await expect(page.locator('[data-test="ledger-group-summary"]').first()).toHaveText('October 2026 · 4 transactions');
      await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 4 shown');
      // Muted, never red.
      const [ink, muted] = await line.evaluate((el) => {
        // The muted ink mixes with the ink it inherits, so the probe stands
        // beside the line, under the same parent, not inside it.
        const probe = document.createElement('span');
        probe.style.color = 'var(--text-muted)';
        el.parentElement!.appendChild(probe);
        const out = [getComputedStyle(el).color, getComputedStyle(probe).color];
        probe.remove();
        return out;
      });
      expect(ink).toBe(muted);
      // The focused line's ring stands off it by its offset, so it clears
      // Restore and the text without padding inside the line (design c83261
      // point 3).
      const ring = await line.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { style: cs.outlineStyle, offset: parseFloat(cs.outlineOffset), padStart: parseFloat(cs.paddingInlineStart), padEnd: parseFloat(cs.paddingInlineEnd) };
      });
      expect(ring.style).toBe('solid');
      expect(ring.offset).toBeGreaterThanOrEqual(2);
      expect([ring.padStart, ring.padEnd]).toEqual([0, 0]);
      // Restore ends on the row's own end edge, where Edit does on the rows
      // around it (design c83261 point 3).
      const [restoreEnd, editEnd] = await Promise.all([
        line.locator('[data-test="row-line-restore"]').evaluate((e) => e.getBoundingClientRect().right),
        // The table's Edit button from 640px; the card's "Edit" door below.
        rowOf(page, 'M-1').locator('[data-test="payment-edit"]:visible, [data-test="card-door"]:visible').first().evaluate((e) => e.getBoundingClientRect().right),
      ]);
      expect(Math.abs(restoreEnd - editEnd), `Restore ends at ${restoreEnd}, Edit at ${editEnd}`).toBeLessThanOrEqual(1);
      await page.keyboard.press('Tab');
      await expect(line.locator('[data-test="row-line-restore"]')).toBeFocused();
      if (size.width < 640) {
        const box = (await page.locator('[data-test="payment-line"][data-line-for="p2"]').boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        const restore = (await line.locator('[data-test="row-line-restore"]').boundingBox())!;
        expect(restore.height).toBeGreaterThanOrEqual(44);
        expect(restore.x + restore.width).toBeLessThanOrEqual(size.width);
      } else {
        // One table row across every column.
        await expect(page.locator('[data-test="payment-line"][data-line-for="p2"] td')).toHaveCount(1);
      }
    });
  }

  test('a payment that was on a draft says it was taken off its draft', async ({ page }) => {
    await open(page, newFake(), SIZES[1]);
    await removeInDialog(page, 'M-3');
    await expect(lineFor(page, 'p3').locator('[data-test="row-line-text"]')).toHaveText('Removed: Atelier Ost, €120.00. Taken off its draft.');
  });

  test('Restore on the line puts the row back in its place, and its door takes focus', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, SIZES[1]);
    await removeInDialog(page, 'M-2');
    await lineFor(page, 'p2').locator('[data-test="row-line-restore"]').click();
    await expect(rowOf(page, 'M-2')).toBeVisible();
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(0);
    expect(await order(page)).toEqual(['M-1', 'M-2', 'M-E1', 'M-3', 'M-4']);
    await expect(rowOf(page, 'M-2').locator('[data-test="payment-edit"]')).toBeFocused();
    expect(fake.requests.filter((r) => r.path === '/invoicing/payments/restore').map((r) => JSON.parse(r.body))).toEqual([{ ids: [2] }]);
  });

  for (const size of SIZES) {
    test(`at ${size.label}: a bulk Remove of three leaves three lines, the first focused`, async ({ page }) => {
      await open(page, newFake(), size);
      for (const txn of ['M-1', 'M-2', 'M-E1']) await rowOf(page, txn).locator('[data-test="payment-select"]').getByRole('checkbox').check();
      const remove = page.locator('[data-test="bulk-remove"]');
      await remove.click();
      await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
      await remove.click();
      await expect(page.locator('[data-test="payment-line"]')).toHaveCount(3);
      await expect(lineFor(page, 'p1').locator('[data-test="row-line-text"]')).toHaveText('Removed: Galerie Nord, €350.00');
      await expect(lineFor(page, 'e101').locator('[data-test="row-line-text"]')).toHaveText('Removed: Farbenhaus, -€45.99');
      await expect(lineFor(page, 'p1')).toBeFocused();
      await expect(lineFor(page, 'p1')).toBeInViewport();
      expect(await order(page)).toEqual(['line:p1', 'line:p2', 'line:e101', 'M-3', 'M-4']);
    });
  }

  // Design c83261: "-" never ends a line with the amount starting the next.
  // The payee wraps; the signed amount moves whole.
  test('at 390 a removed expense whose payee wraps keeps -€45.99 on one line', async ({ page }) => {
    const fake = newFake();
    fake.expenses[0].payee = 'Farbenhaus Großhandel für Wandfarben, Lacke und Malerbedarf';
    await open(page, fake, SIZES[0]);
    await rowOf(page, 'M-E1').locator('[data-test="payment-select"]').getByRole('checkbox').check();
    const remove = page.locator('[data-test="bulk-remove"]');
    await remove.click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await remove.click();
    const text = lineFor(page, 'e101').locator('[data-test="row-line-text"]');
    await expect(text).toHaveText('Removed: Farbenhaus Großhandel für Wandfarben, Lacke und Malerbedarf, -€45.99');
    expect(await text.evaluate((e) => e.getClientRects().length > 1 || e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight) * 1.5), 'the payee wraps').toBe(true);
    const amount = text.locator('[data-test="row-line-amount"]');
    await expect(amount).toHaveText('-€45.99');
    expect(await amount.evaluate((e) => e.getClientRects().length), 'the amount is on one line').toBe(1);
  });

  test('leaving the tab and coming back shows no line', async ({ page }) => {
    await open(page, newFake(), SIZES[1]);
    await removeInDialog(page, 'M-2');
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(1);
    await page.getByRole('tab', { name: 'Book' }).click();
    await page.getByRole('tab', { name: 'Transactions' }).click();
    await expect(rowOf(page, 'M-1')).toBeVisible();
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(0);
  });

  // Review point 3: a line is hidden when a filter would hide its row.
  test('a line follows the filters as its row would', async ({ page }) => {
    await open(page, newFake(), SIZES[1]);
    await removeInDialog(page, 'M-2');
    await page.getByRole('radio', { name: 'Out' }).click();
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(0);
    await page.getByRole('radio', { name: 'All' }).click();
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(1);
  });

  // Review point 4.
  test('a line goes when its row is restored in the removed view, and a refused Restore says what is true', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, SIZES[1]);
    await removeInDialog(page, 'M-2');
    await removeInDialog(page, 'M-4');
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(2);
    await page.locator('[data-test="removed-show"]').click();
    const view = page.locator('[data-test="removed-view"]');
    await view.locator('[data-test="removed-payment-row"][data-txn="M-2"] [data-test="removed-select"]').click();
    await view.locator('[data-test="removed-restore"]').click();
    const restored = view.locator('[data-test="removed-line"][data-line-for="p2"] [data-test="row-line"]');
    await expect(restored).toHaveText('Restored to October 2026.');
    await expect(restored).toBeFocused();
    await expect(restored.locator('button')).toHaveCount(0);
    await view.locator('[data-test="removed-back"]').click();
    await expect(page.locator('[data-test="payment-line"][data-line-for="p2"]')).toHaveCount(0);
    await expect(rowOf(page, 'M-2')).toBeVisible();

    // M-4 is restored behind the page's back; its line's Restore is refused.
    fake.payments.find((p) => p.id === 4)!.removed_at = null;
    fake.refuseRestore = { error: { code: 'not_removed', message: 'payment M-4 is not removed' } };
    await lineFor(page, 'p4').locator('[data-test="row-line-restore"]').click();
    await expect(lineFor(page, 'p4').locator('[data-test="row-line-text"]')).toHaveText('Already restored.');
    await expect(lineFor(page, 'p4').locator('[data-test="row-line-restore"]')).toHaveCount(0);
    await expect(lineFor(page, 'p4')).toHaveAttribute('role', 'status');
  });

  test('Delete for good in the removed view leaves the app\'s own delete sentence, and the view stays until Back', async ({ page }) => {
    await open(page, newFake(), SIZES[0]);
    await removeInDialog(page, 'M-2');
    await page.locator('[data-test="removed-show"]').click();
    const view = page.locator('[data-test="removed-view"]');
    await view.locator('[data-test="removed-select-all"]').getByRole('checkbox').check();
    // Below 640px the actions are in the bar pinned to the bottom, outside
    // the view (#12289 ruling 1).
    await page.locator('[data-test="removed-purge"]').click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="removed-purge"]').click();
    const line = view.locator('[data-test="removed-line"] [data-test="row-line"]');
    await expect(line).toHaveText('Deleted from your book; the change is kept in its history.');
    await expect(line).toBeFocused();
    await expect(line).toBeInViewport();
    await expect(view.locator('[data-test="removed-payment-row"]')).toHaveCount(0);
  });
});

test.describe('#12301 a saved row that moved says where it went', () => {
  test('a date in another month: "Saved. Now under September 2026." in its old place; a filter change takes it', async ({ page }) => {
    await open(page, newFake(), SIZES[1]);
    const dialog = await openEdit(page, 'M-2');
    await dialog.getByLabel('Date received').fill('2026-09-18');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    const line = lineFor(page, 'p2');
    await expect(line.locator('[data-test="row-line-text"]')).toHaveText('Saved. Now under September 2026.');
    await expect(line).toBeFocused();
    await expect(line.locator('[data-test="row-line-restore"]')).toHaveCount(0);
    await page.getByRole('radio', { name: 'In' }).click();
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(0);
  });

  test('a change in place leaves no line', async ({ page }) => {
    await open(page, newFake(), SIZES[1]);
    const dialog = await openEdit(page, 'M-2');
    await dialog.getByLabel('Date received').fill('2026-10-19');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    await expect(rowOf(page, 'M-2')).toBeVisible();
    await expect(page.locator('[data-test="payment-line"]')).toHaveCount(0);
  });
});

test.describe('#12301 a deleted draft leaves a line on the Invoices list', () => {
  for (const size of SIZES) {
    test(`at ${size.label}: "Draft deleted. Its payments can be invoiced again." where it stood, focused`, async ({ page }) => {
      const fake = newFake();
      await open(page, fake, size);
      await page.getByRole('tab', { name: 'Invoices' }).click();
      await page.getByRole('combobox', { name: 'Work done in' }).click();
      await page.getByRole('option', { name: 'All months', exact: true }).click();
      await page.locator('[data-test="invoice-row"][data-invoice-id="12"]').click();
      await page.locator('[data-test="draft-delete"]').click();
      // Delete draft asks first (system_3 #12313).
      await expect(page.locator('[data-test="draft-delete"]')).toHaveText('Delete this draft');
      await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
      await page.locator('[data-test="draft-delete"]').click();
      await expect(page.locator('[data-test="invoice-editor"]')).toHaveCount(0);
      const line = page.locator('[data-test="invoice-line"][data-invoice-id="12"] [data-test="row-line"]');
      await expect(line).toHaveText('Draft deleted. Its payments can be invoiced again.');
      await expect(line).toBeFocused();
      await expect(line).toBeInViewport();
      await expect(page.locator('[data-test="invoice-row"][data-invoice-id="12"]')).toHaveCount(0);
      // The Drafts fold counts its one draft left.
      await expect(page.locator('[data-test="invoice-group-summary"]').first()).toHaveText('Drafts · 1');
    });
  }

  test('a draft that covered no payment says only "Draft deleted."', async ({ page }) => {
    await open(page, newFake(), SIZES[1]);
    await page.getByRole('tab', { name: 'Invoices' }).click();
    await page.getByRole('combobox', { name: 'Work done in' }).click();
    await page.getByRole('option', { name: 'All months', exact: true }).click();
    await page.locator('[data-test="invoice-row"][data-invoice-id="13"]').click();
    await page.locator('[data-test="draft-delete"]').click();
    // Delete draft asks first (system_3 #12313).
    await expect(page.locator('[data-test="draft-delete"]')).toHaveText('Delete this draft');
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="draft-delete"]').click();
    await expect(page.locator('[data-test="invoice-line"][data-invoice-id="13"] [data-test="row-line"]')).toHaveText('Draft deleted.');
  });
});
