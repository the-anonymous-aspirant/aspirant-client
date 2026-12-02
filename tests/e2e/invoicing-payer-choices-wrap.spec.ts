import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';

/** Invoices app (system_3 #12391, amending §3.115): a button under "Paid by"
 *  or under a row's name in "Add payers" prints a name, so it cannot always be
 *  as wide as its label. It is never wider than the space it stands in, and
 *  its label wraps, left-aligned. A label that fits stays one line, 27px high.
 *
 *  §3.115's own test (scrollWidth − clientWidth ≤ 0 on the button) cannot see
 *  this: an unwrapped button measures 0 and still stands outside the dialog.
 *  So each button is measured against its container's right edge. Which box
 *  scrolls is not asserted.
 *
 *  Every call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered first. Every name is invented. */

type Json = Record<string, any>;

const TYPED = 'Mara-Sophie Esempio-Fittizio'; // 28 characters
const BOOK = 'Mara-Sophie Esempio-Fittizio-Beispiel'; // "Use …" is 41 characters

interface Fake {
  clients: Json[];
  payers: Json[];
}

const payerRow = (over: Json = {}): Json => ({
  key: 'email:mse@example.test', payer: TYPED, tidied_name: TYPED, paypal_email: 'mse@example.test',
  payment_ids: [21], payment_count: 1, totals: [{ currency: 'EUR', cents: 24000 }],
  first_paid_on: '2026-08-12', last_paid_on: '2026-08-12', ...over,
});

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/expense-categories' && method === 'GET') return json(route, 200, { categories: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/payers/candidates' && method === 'GET') return json(route, 200, { payers: fake.payers, left_out: {} });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
}

async function openPaidBy(page: Page): Promise<Locator> {
  await mock(page, { clients: [{ id: 1, name: BOOK, paypal_email: '' }], payers: [] });
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  await openWaysIn(page);
  await page.locator('[data-test="manual-new"]').click();
  const form = page.locator('[data-test="manual-form"]');
  await expect(form).toBeVisible();
  await page.locator('[data-test="manual-payer"]').fill(TYPED);
  await expect(page.locator('[data-test="manual-payer-line"]')).toHaveText('Close to a client in your book:');
  await expect(page.locator('[data-test="manual-payer-add-new"]')).toHaveText(`Add “${TYPED}” as a new client`);
  await expect(page.locator('[data-test="manual-payer-use-1"]')).toHaveText(`Use ${BOOK}`);
  return form;
}

async function openPayers(page: Page, fake: Fake): Promise<Locator> {
  await mock(page, fake);
  await page.getByRole('tab', { name: 'Clients' }).click();
  await page.locator('[data-test="clients-add-from-payments"]').click();
  await expect(page.locator('[data-test="payers-dialog"]')).toBeVisible();
  const rows = page.locator('[data-test="payers-row"]');
  for (let i = 0; i < fake.payers.length; i++) await rows.nth(i).locator('input[type="checkbox"]').check();
  return rows;
}

/** Each button inside `choices`, against `container`'s right edge: px past it, and its box. */
async function measure(container: Locator, choices: Locator) {
  const edge = await container.evaluate((el) => el.getBoundingClientRect().right);
  return choices.locator('button').evaluateAll(
    (els, edge) =>
      els.map((b) => {
        const r = b.getBoundingClientRect();
        const label = b.querySelector('.btn__label') as HTMLElement;
        const lh = parseFloat(getComputedStyle(label).lineHeight) || parseFloat(getComputedStyle(b).fontSize);
        return {
          text: (b.textContent || '').trim(),
          past: Math.round(r.right - edge),
          height: Math.round(r.height),
          lines: Math.round(label.getBoundingClientRect().height / lh),
        };
      }),
    edge,
  );
}

const closeFake = (): Fake => ({ clients: [{ id: 1, name: BOOK, paypal_email: '' }], payers: [payerRow()] });
// Two ticked rows of one new 28-character name: the later one offers "Add as a second …".
const twinFake = (): Fake => ({
  clients: [{ id: 1, name: 'Galerie Nord', paypal_email: '' }],
  payers: [payerRow(), payerRow({ key: 'name:mse', paypal_email: '', payment_ids: [31] })],
});

test.describe('#12391 a button that prints a name wraps inside its dialog', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  for (const width of [360, 390]) {
    test(`"Paid by" at ${width}px: every choice ends inside the form`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const form = await openPaidBy(page);
      const got = await measure(form, page.locator('[data-test="manual-payer-choices"]'));
      expect(got).toHaveLength(2);
      expect(got.filter((b) => b.past > 0), 'buttons past the form edge').toEqual([]);
    });

    test(`"Add payers" at ${width}px: every choice ends inside its row`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const rows = await openPayers(page, closeFake());
      const row = rows.nth(0);
      const got = await measure(row, row.locator('[data-test="payers-row-book-choices"]'));
      expect(got).toHaveLength(2);
      expect(got.filter((b) => b.past > 0), 'buttons past the row edge').toEqual([]);
    });

    test(`"Add as a second …" at ${width}px ends inside its row`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const rows = await openPayers(page, twinFake());
      const row = rows.nth(1);
      await expect(row.locator('[data-test="payers-row-book-add-second"]')).toHaveText(`Add as a second ${TYPED}`);
      const got = await measure(row, row.locator('[data-test="payers-row-book-choices"]'));
      expect(got).toHaveLength(1);
      expect(got.filter((b) => b.past > 0), 'buttons past the row edge').toEqual([]);
    });
  }

  test('at 1440 a label that fits stays one line, 27px high', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const form = await openPaidBy(page);
    const paidBy = await measure(form, page.locator('[data-test="manual-payer-choices"]'));
    await page.keyboard.press('Escape');
    await page.goto('about:blank');
    const rows = await openPayers(page, closeFake());
    const payers = await measure(rows.nth(0), rows.nth(0).locator('[data-test="payers-row-book-choices"]'));
    const all = [...paidBy, ...payers];
    expect(all).toHaveLength(4);
    expect(all.filter((b) => b.lines !== 1), 'more than one line').toEqual([]);
    expect(all.filter((b) => b.height !== 27), 'not 27px high').toEqual([]);
  });
});
