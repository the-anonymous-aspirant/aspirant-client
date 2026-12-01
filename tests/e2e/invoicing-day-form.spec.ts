import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { MONTHS_SHORT, formatDay, writtenBerlinDay, writtenDay } from '../../src/components/invoicing/days.js';

/** system_3 #12290: a day on the Invoices app's screens is written one way,
 *  "23 Nov 2026". Data keeps the stored day ("2026-11-23"): a date field's
 *  value, a key, a file name, a CSV and the Book PDF. Every call is answered
 *  by an in-memory fake; a catch-all /api/ → 404 is registered first, so
 *  nothing reaches a server. All records are invented. */

type Json = Record<string, any>;

test.describe('#12290 the written day, as a unit', () => {
  test('the stored day, written: no leading zero, the app\'s month names', () => {
    expect(writtenDay('2026-11-03T00:00:00Z')).toBe('3 Nov 2026');
    expect(writtenDay('2026-11-23')).toBe('23 Nov 2026');
    expect(writtenDay('2026-09-21T00:00:00Z')).toBe('21 Sep 2026');
    expect(MONTHS_SHORT.map((_, i) => writtenDay(`2026-${String(i + 1).padStart(2, '0')}-01`))).toEqual([
      '1 Jan 2026', '1 Feb 2026', '1 Mar 2026', '1 Apr 2026', '1 May 2026', '1 Jun 2026',
      '1 Jul 2026', '1 Aug 2026', '1 Sep 2026', '1 Oct 2026', '1 Nov 2026', '1 Dec 2026',
    ]);
  });

  test('nothing, or not a day, writes nothing', () => {
    for (const v of [null, undefined, '', 'soon', '2026-13-01', '2026-00-10']) expect(writtenDay(v as any)).toBe('');
  });

  test('a browser five hours behind UTC does not move a stored day to the day before', () => {
    const before = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      // Midnight UTC is the evening before in New York; the stored day is read
      // from its digits, not from a Date in the browser's zone.
      expect(new Date('2026-11-03T00:00:00Z').getDate()).toBe(2);
      expect(writtenDay('2026-11-03T00:00:00Z')).toBe('3 Nov 2026');
      expect(formatDay('2026-11-03T00:00:00Z')).toBe('2026-11-03');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  test('a moment is written as its day in Berlin', () => {
    expect(writtenBerlinDay('2026-11-23T23:30:00Z')).toBe('24 Nov 2026');
    expect(writtenBerlinDay('2026-11-23T22:30:00Z')).toBe('23 Nov 2026');
    expect(writtenBerlinDay('2026-07-01T21:59:00Z')).toBe('1 Jul 2026');
    expect(writtenBerlinDay('not a time')).toBe('');
  });
});

// --- A fake with something on every tab -----------------------------------

interface Fake {
  payments: Json[];
  expenses: Json[];
  invoices: Json[];
  requests: Array<{ method: string; path: string; body: string }>;
}

const payment = (id: number, over: Json = {}) => ({
  id, kind: 'incoming', entry: 'manual', source: 'manual', transaction_id: `M-${id}`, method: 'bank_transfer',
  reference: '', paid_on: '2026-10-03T00:00:00Z', currency: 'EUR', gross_cents: 30000, sender_name: 'Dragan Petrovic',
  sender_email: '', note: 'Wandbild', category: 'paid_work', client_id: 1, on_invoice: false, on_issued_invoice: false,
  invoice: null, ...over,
});

const expense = (id: number, over: Json = {}) => ({
  id, source: 'manual', transaction_id: `M-e${id}`, paid_on: '2026-10-07T00:00:00Z', currency: 'EUR',
  amount_cents: 4599, note: 'Pinsel', category: 'materials and supplies', client_id: null, entry: 'manual',
  reference: '', ...over,
});

const invoice = (id: number, over: Json = {}) => ({
  id, status: 'issued', client_id: 1, client_name: 'Dragan Petrovic', invoice_number: `2026-00${id}`, number: id,
  issue_date: '2026-11-13T00:00:00Z', service_date_from: '2026-11-03T00:00:00Z', service_date_to: '2026-11-03T00:00:00Z',
  vat_rate_bp: 0, total_cents: 30000, currency: 'EUR', payment_ids: [], ...over,
});

function newFake(): Fake {
  return {
    payments: [payment(1, { on_invoice: true, on_issued_invoice: true }), payment(2, { paid_on: '2026-11-03T00:00:00Z', client_id: 2, sender_name: 'Galerie Nord', gross_cents: 12000 })],
    expenses: [expense(1)],
    invoices: [
      invoice(1, { issue_date: '2026-09-21T00:00:00Z', service_date_from: '2026-09-02T00:00:00Z', service_date_to: '2026-09-04T00:00:00Z', payment_ids: [1] }),
      invoice(2),
      invoice(3, { status: 'draft', invoice_number: null, number: null, issue_date: null, client_id: 2, client_name: 'Galerie Nord', total_cents: 12000, payment_ids: [2] }),
    ],
    requests: [],
  };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

function detailOf(fake: Fake, inv: Json): Json {
  const payments = fake.payments.filter((p) => inv.payment_ids.includes(p.id));
  return {
    invoice: inv,
    line_items: [{ id: inv.id * 100, position: 1, description: 'Wandbild', quantity_milli: 1000, unit_price_cents: inv.total_cents, line_total_cents: inv.total_cents }],
    payments,
    warnings: [],
    client_name: inv.client_name,
  };
}

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    if (method !== 'GET') fake.requests.push({ method, path, body: req.postData() || '' });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 3 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Dragan Petrovic', address: 'Nordweg 2\n13353 Berlin', email: '', paypal_email: '', created_at: '2026-08-14T09:00:00Z', updated_at: '2026-10-02T09:00:00Z' }, { id: 2, name: 'Galerie Nord', address: 'Südweg 1', email: '', paypal_email: '', created_at: '2026-08-20T09:00:00Z' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: [{ id: 1, name: 'materials and supplies', counts_as: 'materials and supplies', builtin: true, created_at: '2026-01-01T00:00:00Z' }] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [] });
    if (path === '/invoicing/invoices' && method === 'GET') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: fake.invoices.filter((i) => !status || i.status === status) });
    }
    const m = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (m) {
      const inv = fake.invoices.find((i) => i.id === Number(m[1]));
      if (!inv) return json(route, 404, { error: { code: 'not_found', message: 'Invoice not found' } });
      return json(route, 200, detailOf(fake, inv));
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake, tab: string): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: tab }).click();
}

// Every rendered text and accessible name on the page, less the values of
// date fields (a date field's value is the stored day by HTML's rule).
async function isoDaysShown(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const iso = /\d{4}-\d{2}-\d{2}/;
    const found: string[] = [];
    const root = document.querySelector('main') || document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || el.closest('script, style, [hidden]')) continue;
      if (iso.test(n.textContent || '')) found.push(`text: ${(n.textContent || '').trim()}`);
    }
    for (const el of Array.from(root.querySelectorAll('[aria-label], [title], [placeholder]'))) {
      for (const a of ['aria-label', 'title', 'placeholder']) {
        const v = el.getAttribute(a);
        if (v && iso.test(v)) found.push(`${a}: ${v}`);
      }
    }
    for (const el of Array.from(root.querySelectorAll('input, select, textarea')) as HTMLInputElement[]) {
      if (el.type !== 'date' && iso.test(el.value)) found.push(`value of ${el.type || el.tagName}: ${el.value}`);
    }
    return found;
  });
}

const draftDialog = (page: Page) => page.getByRole('dialog');

test.describe('#12290 a stored day stays the stored day', () => {
  // A browser five hours behind UTC, where a Date of the stored midnight is
  // the evening before.
  test.use({ timezoneId: 'America/New_York' });

  test('a draft with service days, opened and saved unchanged, sends the same two days', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Invoices');
    await page.locator('[data-test="invoice-row"]', { hasText: 'Galerie Nord' }).click();
    await expect(draftDialog(page)).toContainText('Draft invoice');
    await expect(page.locator('[data-test="draft-from"]')).toHaveValue('2026-11-03');
    await expect(page.locator('[data-test="draft-to"]')).toHaveValue('2026-11-03');
    await page.locator('[data-test="draft-save"]').click();
    await expect.poll(() => fake.requests.filter((r) => r.method === 'PUT').length).toBe(1);
    const body = JSON.parse(fake.requests.find((r) => r.method === 'PUT')!.body);
    expect(body.service_date_from).toBe('2026-11-03');
    expect(body.service_date_to).toBe('2026-11-03');
  });

  test('the issued invoice\'s days are written as stored, not as the evening before', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Invoices');
    const row = page.locator('[data-test="invoice-row"]', { hasText: '2026-002' });
    await expect(row).toContainText('13 Nov 2026');
    await expect(row).not.toContainText('12 Nov 2026');
  });
});

for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`#12290 no stored day is written on screen at ${size.width}`, () => {
    test.use({ viewport: size });

    for (const tab of ['Transactions', 'Invoices', 'Book', 'Clients']) {
      test(`the ${tab} tab`, async ({ page }) => {
        await open(page, newFake(), tab);
        // Wait for the tab's records, so the sweep reads them, not a loader.
        const ready: Record<string, string> = {
          Transactions: '[data-test="row-amount"]',
          Invoices: '[data-test="invoice-row"]',
          Book: '[data-test="book-panel"]',
          Clients: '[data-test="client-row"]',
        };
        await expect(page.locator(ready[tab]).first()).toBeAttached();
        if (tab !== 'Clients') await expect(page.getByText(/\d{1,2} (Sep|Oct|Nov) 2026/).first()).toBeAttached();
        expect(await isoDaysShown(page)).toEqual([]);
      });
    }

    test('the draft and the issued invoice', async ({ page }) => {
      await open(page, newFake(), 'Invoices');
      await page.locator('[data-test="invoice-row"]', { hasText: 'Galerie Nord' }).click();
      await expect(draftDialog(page)).toContainText('3 Nov 2026');
      expect(await isoDaysShown(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(draftDialog(page)).toHaveCount(0);
      // November's group is open; September's starts closed.
      await page.locator('[data-test="invoice-row"]', { hasText: '2026-002' }).click();
      await expect(draftDialog(page)).toContainText('13 Nov 2026');
      expect(await isoDaysShown(page)).toEqual([]);
    });

    // Invoices of 21 Sep and 13 Nov: the last one is 13 Nov.
    test('a client\'s last invoice, in Edit client', async ({ page }) => {
      await open(page, newFake(), 'Clients');
      // A letter group may start closed (#10003's openAllLetters).
      await expect(page.locator('[data-test="client-group"], [data-test="client-list"]').first()).toBeAttached();
      for (const g of await page.locator('[data-test="client-group"]').all()) {
        if (!(await g.evaluate((el) => (el as HTMLDetailsElement).open))) await g.locator('[data-test="client-group-summary"]').click();
      }
      const row = page.locator('[data-test="client-row"][data-client-id="1"]');
      await expect(row).toBeVisible();
      const button = row.locator('[data-test="client-edit-1"]');
      if (await button.count()) await button.click();
      else await row.locator('strong').first().click();
      await expect(page.locator('[data-test="client-stats-last"]')).toHaveText('13 Nov 2026');
      expect(await isoDaysShown(page)).toEqual([]);
    });
  });
}
