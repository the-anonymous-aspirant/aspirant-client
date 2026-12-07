import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { pastDeaf, pressTwice } from './helpers/armedPress';
import { expectTickArea } from './helpers/tickArea';
import { expectRefusalReads } from './helpers/refusalInk';

/** The removed view on Transactions (system_3 #10633, design §3.143 Decision
 *  6): "Show N removed transactions" below the list, absent at zero; the rows open in
 *  place with "Back to transactions"; Restore brings a row back unchanged;
 *  Delete for good arms first and never promises erasure (security c66065);
 *  the import line's "restore it on Transactions" opens the view (D14).
 *  Invented records; an in-memory fake behind a catch-all 404. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  expenses: Json[];
  requests: Array<{ method: string; path: string; body: string; search: string }>;
  // Paths that answer 409 not_removed (#12289), and whether a read of the
  // removed lists fails.
  refuse?: string[];
  failRemovedReads?: boolean;
}

const pay = (o: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: '', note: '',
  client_id: null, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, created_at: '2026-10-01T09:00:00Z', ...o,
});
const spend = (o: Json): Json => ({ currency: 'EUR', client_id: null, reference: '', payee: '', note: '', removed_at: null, created_at: '2026-10-01T09:00:00Z', ...o });
const REMOVED = '2026-11-12T10:00:00Z';

const newFake = (withRemoved = true): Fake => ({
  payments: [
    pay({ id: 1, transaction_id: 'N26-live', source: 'n26', entry: 'import', paid_on: '2026-10-20T00:00:00Z', sender_name: 'Galerie Nord', note: 'Mural', category: 'paid_work', client_id: 1, gross_cents: 35000 }),
    pay({ id: 2, transaction_id: 'PP-gone', source: 'paypal', entry: 'import', paid_on: '2026-10-18T00:00:00Z', sender_name: 'Mara Esempio', note: 'Portrait', category: 'gift', client_id: 1, gross_cents: 4500, removed_at: withRemoved ? REMOVED : null }),
  ],
  expenses: [
    spend({ id: 2, transaction_id: 'N26-exp-gone', source: 'n26', entry: 'import', paid_on: '2026-10-16T00:00:00Z', reference: 'Copyshop Esempio', note: 'Prints', category: 'other', amount_cents: 1250, removed_at: withRemoved ? REMOVED : null }),
    spend({ id: 3, transaction_id: 'M-exp-gone', source: 'manual', entry: 'manual', paid_on: '2026-10-12T00:00:00Z', payee: 'Deutsche Bahn', note: 'Train', category: 'travel', amount_cents: 8900, removed_at: withRemoved ? REMOVED : null }),
  ],
  requests: [],
});

const json = (route: Route, status: number, body: Json) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake) {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '', search: url.search });
    const removed = url.searchParams.get('removed') === 'true';
    if (removed && fake.failRemovedReads) return json(route, 500, { error: { code: 'internal', message: 'down' } });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 15 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments.filter((p) => !!p.removed_at === removed) });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses.filter((e) => !!e.removed_at === removed) });
    if (path === '/invoicing/invoices') return json(route, 200, { invoices: [] });
    const m = path.match(/^\/invoicing\/(payments|expenses)\/(restore|purge)$/);
    if (m && method === 'POST') {
      if (fake.refuse?.includes(path)) return json(route, 409, { error: { code: 'not_removed', message: 'not removed' } });
      const ids: number[] = JSON.parse(req.postData() || '{}').ids || [];
      const list = m[1] === 'payments' ? fake.payments : fake.expenses;
      for (const id of ids) {
        const i = list.findIndex((r) => r.id === id);
        if (m[2] === 'restore') list[i].removed_at = null;
        else list.splice(i, 1);
      }
      return json(route, 200, { action: m[2], ids });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake) {
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payment-row"]').first()).toBeVisible();
}

const posts = (fake: Fake) => fake.requests.filter((r) => r.method === 'POST').map((r) => ({ path: r.path, body: JSON.parse(r.body) }));

test.describe('#10633 Removed rows on Transactions', () => {
  test('"Show N removed transactions" is absent when nothing is removed', async ({ page }) => {
    const fake = newFake(false);
    await open(page, fake);
    // Positive control: the panel did ask for the removed lists.
    await expect.poll(() => fake.requests.some((r) => r.path === '/invoicing/expenses' && r.search.includes('removed=true'))).toBe(true);
    await expect(page.locator('[data-test="removed-show"]')).toHaveCount(0);
  });

  test('the ghost opens the removed rows in place, and Back returns to the list', async ({ page }) => {
    await open(page, newFake());
    const show = page.locator('[data-test="removed-show"]');
    await expect(show).toHaveText('Show 3 removed transactions');
    await show.click();
    const view = page.locator('[data-test="removed-view"]');
    await expect(view).toBeVisible();
    await expect(view.getByRole('heading', { name: 'Removed transactions' })).toBeVisible();
    await expect(view.locator('[data-test="removed-payment-row"], [data-test="removed-expense-row"]')).toHaveCount(3);
    // In place: the list and its toolbar are gone while the view is open.
    await expect(page.locator('[data-test="payment-row"], [data-test="category-filter"], [data-test="removed-show"]')).toHaveCount(0);
    await view.locator('[data-test="removed-back"]').click();
    await expect(view).toHaveCount(0);
    await expect(page.locator('[data-test="payment-row"]')).toHaveCount(1);
  });

  test('Restore brings a payment and an expense back unchanged', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await page.locator('[data-test="removed-show"]').click();
    const view = page.locator('[data-test="removed-view"]');
    await view.locator('[data-test="removed-payment-row"][data-txn="PP-gone"] [data-test="removed-select"]').click();
    await view.locator('[data-test="removed-expense-row"][data-txn="M-exp-gone"] [data-test="removed-select"]').click();
    await page.locator('[data-test="removed-restore"]').click();
    await expect.poll(() => posts(fake)).toEqual([
      { path: '/invoicing/payments/restore', body: { ids: [2] } },
      { path: '/invoicing/expenses/restore', body: { ids: [3] } },
    ]);
    await expect(view.locator('[data-test="removed-payment-row"], [data-test="removed-expense-row"]')).toHaveCount(1);
    await view.locator('[data-test="removed-back"]').click();
    const back = page.locator('[data-test="payment-row"][data-txn="PP-gone"]');
    await expect(back.locator('[data-test="row-amount"]')).toHaveText('€45.00');
    await expect(back.locator('[data-test="payment-category"], [data-test="row-category"]')).toContainText('Gift');
    await expect(back.locator('[data-test="row-client"]')).toContainText('Galerie Nord');
    await expect(page.locator('[data-test="expense-row"][data-txn="M-exp-gone"] [data-test="row-amount"]')).toHaveText('-€89.00');
    await expect(page.locator('[data-test="removed-show"]')).toHaveText('Show 1 removed transaction');
  });

  test('Delete for good arms first, never promises erasure, then purges', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await page.locator('[data-test="removed-show"]').click();
    const view = page.locator('[data-test="removed-view"]');
    await view.locator('[data-test="removed-select-all"]').getByRole('checkbox').check();
    const purge = page.locator('[data-test="removed-purge"]');
    await expect(purge).toHaveText('Delete for good');
    await purge.click();
    await expect(purge).toHaveText('Delete 3 transactions for good');
    await expect(page.locator('[data-test="removed-purge-note"]')).toHaveText('Deleted from your book; the change is kept in its history.');
    await expect(view).not.toContainText(/erase|no trace|gone forever/i);
    expect(posts(fake)).toEqual([]);
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await purge.click();
    await expect.poll(() => posts(fake)).toEqual([
      { path: '/invoicing/payments/purge', body: { ids: [2] } },
      { path: '/invoicing/expenses/purge', body: { ids: [2, 3] } },
    ]);
    // Nothing removed is left. Each row left its line, so the view stays
    // until Back (system_3 #12301 ruling 3, review point 5); then the
    // ghost is gone.
    await expect(view.locator('[data-test="removed-payment-row"], [data-test="removed-expense-row"]')).toHaveCount(0);
    await expect(view.locator('[data-test="removed-line"]')).toHaveCount(3);
    await expect(view.locator('[data-test="removed-line"]').first()).toHaveText('Deleted from your book; the change is kept in its history.');
    await view.locator('[data-test="removed-back"]').click();
    await expect(view).toHaveCount(0);
    await expect(page.locator('[data-test="removed-show"]')).toHaveCount(0);
  });
});

// system_3 #12287 ruling 8: a removed row's bare tick box has a 44x44 area on
// a phone, and its text starts after the area.
test.describe('#12287 a removed row\'s tick area on a phone', () => {
  for (const width of [390, 360]) {
    test(`at ${width}px a tap anywhere in the 44x44 area ticks the row`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page, newFake());
      await page.locator('[data-test="removed-show"]').click();
      const row = page.locator('[data-test="removed-view"] [data-test="removed-payment-row"]').first();
      const { area } = await expectTickArea(page, row);
      const body = await row.locator('.removed__body').boundingBox();
      expect(area.x + area.width).toBeLessThanOrEqual(body!.x);
    });
  }
});

// system_3 #12289: the removed view works like the list it came from.
const STALE = 'This was changed since the page loaded. Reload the page to see it as it is now.';
const removedRows = (page: Page) => page.locator('[data-test="removed-view"] [data-test="removed-payment-row"], [data-test="removed-view"] [data-test="removed-expense-row"]');

async function openView(page: Page, fake: Fake, width: number) {
  await page.setViewportSize({ width, height: width < 640 ? 800 : 900 });
  await open(page, fake);
  await page.locator('[data-test="removed-show"]').click();
  await expect(page.locator('[data-test="removed-view"]')).toBeVisible();
}

test.describe('#12289 the removed view works like the list it came from', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test('at 390 Restore and Delete for good are in the bottom bar, only while a transaction is ticked', async ({ page }) => {
    await openView(page, newFake(), 390);
    await expect(page.locator('[data-test="removed-restore"], [data-test="removed-purge"], [data-test="removed-bar"]')).toHaveCount(0);
    await expect(page.locator('[data-test="removed-caption"]')).toHaveCount(0);
    await removedRows(page).first().locator('[data-test="removed-select"]').click();
    const bar = page.locator('[data-test="removed-bar"]');
    await expect(bar).toBeVisible();
    await expect(bar.locator('[data-test="removed-restore"]')).toHaveText('Restore 1');
    await expect(bar.locator('[data-test="removed-purge"]')).toBeEnabled();
    const box = (await bar.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(800);
    // The last card is never under the bar.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const last = (await removedRows(page).last().boundingBox())!;
    const barTop = (await bar.boundingBox())!.y;
    expect(last.y + last.height).toBeLessThanOrEqual(barTop + 1);
    await removedRows(page).first().locator('[data-test="removed-select"]').click();
    await expect(bar).toHaveCount(0);
  });

  test('at 390 the armed note and the refusal line sit in the bar', async ({ page }) => {
    const fake = newFake();
    fake.refuse = ['/invoicing/payments/restore'];
    await openView(page, fake, 390);
    await removedRows(page).first().locator('[data-test="removed-select"]').click();
    const bar = page.locator('[data-test="removed-bar"]');
    await bar.locator('[data-test="removed-purge"]').click();
    await expect(bar.locator('[data-test="removed-purge-note"]')).toHaveText('Deleted from your book; the change is kept in its history.');
    await page.waitForTimeout(700); // a press within 600 ms of arming is not taken anywhere (system_3 #12313)
    await bar.locator('[data-test="removed-restore"]').click();
    await expect(bar.locator('[data-test="removed-error"]')).toHaveText(`Nothing was restored: ${STALE}`);
    await expectRefusalReads(bar.locator('[data-test="removed-error"]'), 'RemovedRows: the phone bar');  // system_3 #12299
  });

  test('at 1440 the removed transactions are the live list\'s table, newest first, with its columns less the controls', async ({ page }) => {
    await openView(page, newFake(), 1440);
    const view = page.locator('[data-test="removed-view"]');
    await expect(view.locator('.removed__row')).toHaveCount(0);
    await expect(view.locator('thead th')).toHaveText(['', 'Date paid', 'Who and what for', 'Category', 'Source', 'Amount']);
    await expect(removedRows(page)).toHaveCount(3);
    expect(await removedRows(page).evaluateAll((rows) => rows.map((r) => r.getAttribute('data-txn')))).toEqual(['PP-gone', 'N26-exp-gone', 'M-exp-gone']);
    const first = removedRows(page).first();
    await expect(first.locator('[data-test="row-category"]')).toHaveText('Gift');
    await expect(first.locator('[data-test="row-source"]')).toHaveText(/paypal/i);
    await expect(view.locator('select, [role="combobox"], [data-test="row-not-in-book"], [data-test="row-invoice"], [data-test="payment-edit"]')).toHaveCount(0);
  });

  test('at 1440 the actions sit on the toolbar\'s right, with a caption while nothing is ticked', async ({ page }) => {
    await openView(page, newFake(), 1440);
    const view = page.locator('[data-test="removed-view"]');
    const caption = view.locator('[data-test="removed-caption"]');
    await expect(caption).toHaveText('Select a transaction to restore it or delete it for good.');
    await expect(view.locator('[data-test="removed-restore"]')).toBeDisabled();
    await expect(view.locator('[data-test="removed-purge"]')).toBeDisabled();
    const all = (await view.locator('[data-test="removed-select-all"]').boundingBox())!;
    const restore = (await view.locator('[data-test="removed-restore"]').boundingBox())!;
    expect(Math.abs(all.y + all.height / 2 - (restore.y + restore.height / 2))).toBeLessThan(12);
    expect(restore.x).toBeGreaterThan(all.x + all.width);
    await removedRows(page).first().locator('[data-test="removed-select"]').click();
    await expect(caption).toHaveCount(0);
    await expect(view.locator('[data-test="removed-restore"]')).toHaveText('Restore 1');
  });

  for (const width of [390, 1440]) {
    test(`at ${width} the view draws no way in, and keeps its title and the way back`, async ({ page }) => {
      await openView(page, newFake(), width);
      await expect(page.locator('[data-test="ways-in-fold"], [data-test="manual-new"], [data-test="expense-new"], [data-test="n26-import"]')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Removed transactions' })).toBeVisible();
      await expect(page.locator('[data-test="removed-back"]')).toBeVisible();
      await page.locator('[data-test="removed-back"]').click();
      await expect(page.locator('[data-test="ways-in-fold"]')).toHaveCount(1);
    });

    // The view closes when it holds no transaction and no line (amendment
    // 1). A restore leaves a line in each restored transaction's place
    // (system_3 #12301 ruling 3), so the view holds it, and focus, until
    // Back, which no longer offers a way into an empty view.
    test(`at ${width} restoring the last transaction leaves its lines, and the view stays until Back`, async ({ page }) => {
      await openView(page, newFake(), width);
      await page.locator('[data-test="removed-select-all"]').getByRole('checkbox').check();
      await page.locator('[data-test="removed-restore"]').click();
      const lines = page.locator('[data-test="removed-view"] [data-test="removed-line"]');
      await expect(lines).toHaveCount(3);
      await expect(lines.first().locator('[data-test="row-line"]')).toBeFocused();
      await expect(removedRows(page)).toHaveCount(0);
      // With no transaction in it, nothing is offered that cannot act: no
      // selection, no caption, no Restore or Delete, no pinned bar (design
      // c83261 point 1). The heading, Back, the lead and the table stay.
      for (const hook of ['removed-select-all', 'removed-caption', 'removed-restore', 'removed-purge', 'removed-bar']) {
        await expect(page.locator(`[data-test="${hook}"]`), hook).toHaveCount(0);
      }
      await expect(page.locator('[data-test="removed-back"]')).toBeVisible();
      await expect(page.locator('[data-test="removed-view"] .removed__lead')).toBeVisible();
      await page.locator('[data-test="removed-back"]').click();
      await expect(page.locator('[data-test="removed-view"]')).toHaveCount(0);
      await expect(page.locator('[data-test="removed-show"]')).toHaveCount(0);
    });

    test(`at ${width} a half-done restore says which half, and keeps the other ticked`, async ({ page }) => {
      const fake = newFake();
      fake.refuse = ['/invoicing/expenses/restore'];
      await openView(page, fake, width);
      await page.locator('[data-test="removed-select-all"]').getByRole('checkbox').check();
      await page.locator('[data-test="removed-restore"]').click();
      await expect(page.locator('[data-test="removed-error"]')).toHaveText(`1 payment restored; 2 expenses kept: ${STALE}`);
      await expectRefusalReads(page.locator('[data-test="removed-error"]'), 'RemovedRows: the page');  // system_3 #12299
      await expect(removedRows(page)).toHaveCount(2);
      await expect(page.locator('[data-test="removed-view"] [data-test="removed-select"] input:checked')).toHaveCount(2);
      if (width < 640) await expect(page.locator('[data-test="removed-bar"] [data-test="removed-error"]')).toHaveCount(1);
    });
  }

  test('Delete for good says which half too', async ({ page }) => {
    const fake = newFake();
    fake.refuse = ['/invoicing/expenses/purge'];
    await openView(page, fake, 1440);
    await page.locator('[data-test="removed-select-all"]').getByRole('checkbox').check();
    const purge = page.locator('[data-test="removed-purge"]');
    await purge.click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await purge.click();
    await expect(page.locator('[data-test="removed-error"]')).toHaveText(`1 payment deleted for good; 2 expenses kept: ${STALE}`);
  });

  test('a failed reread neither empties nor closes the view: the restored transaction leaves, the rest stay', async ({ page }) => {
    const fake = newFake();
    await openView(page, fake, 1440);
    fake.failRemovedReads = true;
    await page.locator('[data-test="removed-view"] [data-txn="PP-gone"] [data-test="removed-select"]').click();
    await page.locator('[data-test="removed-restore"]').click();
    await expect.poll(() => posts(fake)).toEqual([{ path: '/invoicing/payments/restore', body: { ids: [2] } }]);
    await expect(removedRows(page)).toHaveCount(2);
    await expect(page.locator('[data-test="removed-view"]')).toBeVisible();
    await expect(page.locator('[data-test="removed-error"]')).toHaveCount(0);
    // Back on the list the ghost is absent: no count was read.
    await page.locator('[data-test="removed-back"]').click();
    await expect(page.locator('[data-test="removed-show"]')).toHaveCount(0);
  });
});

// system_3 #12313 (§3.173 Decision 6): a double tap, two real presses at one
// point 120 ms apart, arms the button and does nothing more; it stays armed
// with its line, and a press after 600 ms acts.
test.describe('#12313 a double tap on Delete for good', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
  for (const width of [390, 1440]) {
    test(`at ${width}: it arms and purges nothing; a press after 600 ms purges`, async ({ page }) => {
      const fake = newFake();
      await openView(page, fake, width);
      const view = page.locator('[data-test="removed-view"]');
      await view.locator('[data-test="removed-select-all"]').getByRole('checkbox').check();
      const purge = page.locator('[data-test="removed-purge"]');
      expect(await pressTwice(page, purge)).toBeLessThan(600);
      await page.waitForTimeout(300);
      expect(posts(fake)).toEqual([]);
      await expect(purge).toHaveText('Delete 3 transactions for good');
      await expect(page.locator('[data-test="removed-purge-note"]').first()).toBeVisible();
      await pastDeaf(page);
      await purge.click();
      await expect.poll(() => posts(fake).length).toBeGreaterThan(0);
    });
  }
});
