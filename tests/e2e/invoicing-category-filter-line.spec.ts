import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Transactions on a phone, the category filter's set value (system_3 #12293,
 *  §3.167 Decision 3): a filter's state is never cut. Below 640px a set
 *  category that does not fit beside the direction strip takes a line of its
 *  own, and a name longer than that line wraps inside the trigger. At rest
 *  ("All categories") the select stays beside the strip (c66182 on #10627),
 *  so the first screen is as it was.
 *  Every /api call is answered by an in-memory fake, and every record is
 *  invented. A catch-all /api/ → 404 is registered FIRST. */

type Json = Record<string, any>;

const STARTERS = [
  'materials and supplies', 'studio rent and energy', 'insurance and fees', 'advertising', 'travel',
  'office and postage', 'phone and internet', 'advice', 'training', 'other', 'private',
];
// A custom name of 24 characters, and one of the 100 the server allows
// (aspirant-server invoicing_manual_expenses.go).
const CUSTOM_24 = 'Workshop room and kilns.';
const CUSTOM_100 = 'Framing, mounting and glazing for the spring exhibition at the gallery on the north side of the city';
const CATEGORIES = [...STARTERS, CUSTOM_24, CUSTOM_100];

// Starter names show with a capital first letter; a custom name as stored.
const label = (name: string) => (STARTERS.includes(name) ? name.charAt(0).toUpperCase() + name.slice(1) : name);

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page): Promise<void> {
  // One expense per category: the filter offers the categories the rows carry.
  const expenses = CATEGORIES.map((category, i) => ({
    id: 200 + i, transaction_id: `M-e${i}`, source: 'manual', entry: 'manual', currency: 'EUR', client_id: null,
    reference: '', payee: `Shop ${i + 1}`, note: '', removed_at: null, category, amount_cents: 1000 + i,
    paid_on: `2026-10-${String(1 + i).padStart(2, '0')}T00:00:00Z`, created_at: `2026-10-${String(1 + i).padStart(2, '0')}T09:00:00Z`,
  }));
  const payments = [{
    id: 1, transaction_id: 'M-p1', source: 'manual', entry: 'manual', method: 'cash', kind: 'incoming', currency: 'EUR',
    fee_cents: 0, net_cents: 0, sender_email: '', reference: '', client_id: null, on_invoice: false, on_issued_invoice: false,
    invoice: null, removed_at: null, paid_on: '2026-10-20T00:00:00Z', created_at: '2026-10-20T10:00:00Z',
    sender_name: 'Oma Esempio', note: 'Birthday', category: 'gift', gross_cents: 5000,
  }];
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    if (req.method() !== 'GET') return json(route, 404, { error: { code: 'not_found', message: 'read only' } });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [] });
    if (path === '/invoicing/payments') return json(route, 200, { payments });
    if (path === '/invoicing/invoices') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: CATEGORIES.map((name, i) => ({ id: i + 1, name, counts_as: name, builtin: STARTERS.includes(name), created_at: '2026-01-01T00:00:00Z' })) });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

const filter = (page: Page) => page.locator('[data-test="category-filter"]');
const strip = (page: Page) => page.locator('[data-test="direction-filter"]');
const firstRow = (page: Page) => page.locator('[data-test="payment-row"], [data-test="expense-row"]').first();

async function pick(page: Page, name: string, group?: string): Promise<void> {
  await filter(page).click();
  const scope = group ? page.getByRole('group', { name: group, exact: true }) : page;
  await scope.getByRole('option', { name, exact: true }).click();
}

// The value is whole: nothing scrolls inside it, and no part of it leaves the
// trigger or the page.
async function readValue(page: Page) {
  return page.locator('.filter--category .select__value').evaluate((v) => {
    const t = v.closest('.select__trigger') as HTMLElement;
    const [vr, tr] = [v.getBoundingClientRect(), t.getBoundingClientRect()];
    return {
      text: (v.textContent || '').trim(),
      cut: v.scrollWidth > v.clientWidth || v.scrollHeight > v.clientHeight,
      inside: vr.left >= tr.left - 0.5 && vr.right <= tr.right + 0.5 && vr.top >= tr.top - 0.5 && vr.bottom <= tr.bottom + 0.5,
      sideways: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
}

async function besideStrip(page: Page): Promise<boolean> {
  const [s, c] = [(await strip(page).boundingBox())!, (await filter(page).boundingBox())!];
  return Math.abs(c.y - s.y) < s.height && c.x >= s.x + s.width - 0.5;
}

test.describe('#12293 the set category filter on a phone is never cut', () => {
  for (const width of [390, 360]) {
    for (const direction of ['All', 'Out'] as const) {
      test(`under ${direction} every category reads whole (${width}px)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await open(page);
        if (direction === 'Out') await strip(page).getByText('Out', { exact: true }).click();
        for (const name of CATEGORIES) {
          await pick(page, label(name), direction === 'All' ? 'Out' : undefined);
          const want = direction === 'All' ? `Out · ${label(name)}` : label(name);
          await expect(page.locator('.filter--category .select__value')).toHaveText(want);
          const v = await readValue(page);
          expect(v.cut, `"${want}" is cut at ${width}px`).toBe(false);
          expect(v.inside, `"${want}" leaves its trigger at ${width}px`).toBe(true);
          expect(v.sideways, `"${want}" scrolls the page sideways at ${width}px`).toBe(false);
        }
        // The longest name takes a line of its own and wraps there.
        await expect(page.locator('.filter--category')).toHaveClass(/filter--own-line/);
        const trigger = (await page.locator('.filter--category .select__trigger').boundingBox())!;
        const s = (await strip(page).boundingBox())!;
        expect(trigger.y, 'on a line of its own').toBeGreaterThanOrEqual(s.y + s.height - 1);
        expect(trigger.height, 'the trigger grows to hold the wrapped name').toBeGreaterThan(34);
      });
    }

    test(`at rest the select stays beside the strip, and the list starts where it did (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await open(page);
      await expect(page.locator('.filter--category .select__value')).toHaveText('All categories');
      await expect(page.locator('.filter--own-line')).toHaveCount(0);
      expect(await besideStrip(page), 'beside the strip').toBe(true);
      const atRest = (await firstRow(page).boundingBox())!.y;
      console.log(`#12293 ${width}: first transaction top at rest ${atRest}`);
      // A short set value keeps the same layout, so the list does not move.
      await pick(page, 'Gift', 'In');
      await expect(filter(page)).toContainText('In · Gift');
      await expect(page.locator('.filter--own-line')).toHaveCount(0);
      expect(await besideStrip(page), '"In · Gift" stays beside the strip').toBe(true);
      expect((await firstRow(page).boundingBox())!.y).toBe(atRest);
      // Back to all: the long value's own line goes with it.
      await pick(page, label(CUSTOM_100), 'Out');
      await expect(page.locator('.filter--own-line')).toHaveCount(1);
      await pick(page, 'All categories');
      await expect(page.locator('.filter--own-line')).toHaveCount(0);
      expect((await firstRow(page).boundingBox())!.y).toBe(atRest);
    });
  }

  test('from 640px the filter keeps its width and line, set or not', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await open(page);
    const before = (await filter(page).boundingBox())!;
    await pick(page, label(CUSTOM_100), 'Out');
    await expect(page.locator('.filter--own-line')).toHaveCount(0);
    const after = (await filter(page).boundingBox())!;
    expect(after.width).toBe(before.width);
    expect(after.y).toBe(before.y);
  });
});
