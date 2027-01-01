import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app, one door per row (system_3 #11501; design_conventions §3.159
 *  Decision 3; #11497 item 7, operator c70806 on #10985: "the edit button …
 *  all the way to the right, across the page"). On desktop every list's last
 *  column holds the row's door, a bordered `sm` button: "Edit" on
 *  Transactions, the Book and Clients, "Open" on Invoices. An expense's
 *  "Receipt" sits left of it on both tabs that show the expense. On a phone a
 *  tap on the card opens it on all four tabs. Every call is answered by an
 *  in-memory fake; a catch-all /api/ → 404 is registered first, so nothing
 *  reaches a server. Invented records only. */

type Json = Record<string, any>;

interface Fake {
  requests: Array<{ method: string; path: string }>;
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const PAYMENTS = [
  // A long payer address and a note, so the "who" cell is at its fullest.
  {
    id: 1, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: 'PP-P1', paid_on: '2026-10-14T00:00:00Z',
    created_at: '2026-10-15T09:00:00Z', currency: 'EUR', gross_cents: 120000, sender_name: 'Galerie Nord Esempio',
    sender_email: 'buchhaltung.galerie-nord@example.test', note: 'Mural, October, second instalment', category: 'paid_work',
    client_id: 1, on_invoice: false, on_issued_invoice: false, invoice: null,
  },
  {
    id: 2, kind: 'incoming', entry: 'manual', source: 'manual', method: 'bank_transfer', reference: 'RE-17',
    transaction_id: 'M-p2', paid_on: '2026-10-03T00:00:00Z', created_at: '2026-10-04T09:00:00Z', currency: 'EUR',
    gross_cents: 45000, sender_name: 'Mara Esempio', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: 1,
    on_invoice: true, on_issued_invoice: false, invoice: { id: 12, status: 'draft', invoice_number: null },
  },
];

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

async function open(page: Page, tab?: 'Invoices' | 'Book' | 'Clients'): Promise<Fake> {
  const fake = await mock(page);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  if (tab) await page.getByRole('tab', { name: tab, exact: true }).click();
  return fake;
}

/** The door is the last thing in the row's last cell, and its right edge is
 *  the cell's content edge: inside the row, within the cell's padding. */
async function expectDoorFlushRight(row: Locator, door: Locator, what: string): Promise<void> {
  await expect(door, `${what}: the door`).toBeVisible();
  await expect(door, `${what}: bordered`).toHaveClass(/btn--secondary/);
  const inLastCell = await door.evaluate((el) => {
    const cell = el.closest('td');
    return !!cell && cell === cell.parentElement!.lastElementChild;
  });
  expect(inLastCell, `${what}: in the row's last column`).toBe(true);
  const r = (await row.boundingBox())!;
  const d = (await door.boundingBox())!;
  const gap = r.x + r.width - (d.x + d.width);
  expect(gap, `${what}: flush right, ${gap.toFixed(1)}px from the row's edge`).toBeGreaterThanOrEqual(0);
  expect(gap, `${what}: flush right, ${gap.toFixed(1)}px from the row's edge`).toBeLessThanOrEqual(16);
}

const dialog = (page: Page) => page.getByRole('dialog');

test.describe('#11501 desktop: the row\'s door is in the last column, flush right', () => {
  test.skip(({ isMobile }) => isMobile, 'the desktop tables; a phone card opens on a tap');

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('Transactions: Edit on a payment; Receipt then Edit on an expense', async ({ page }) => {
    await open(page);
    const payment = page.locator('[data-test="payment-row"][data-txn="PP-P1"]');
    await expectDoorFlushRight(payment, payment.locator('[data-test="payment-edit"]'), 'payment row');
    await expect(payment.locator('[data-test="expense-receipt"]')).toHaveCount(0);

    const expense = page.locator('[data-test="expense-row"][data-txn="N26-E1"]');
    const edit = expense.locator('[data-test="expense-edit"]');
    const receipt = expense.locator('[data-test="expense-receipt"]');
    await expectDoorFlushRight(expense, edit, 'expense row');
    await expect(receipt).toHaveClass(/btn--secondary/);
    const [e, r] = [(await edit.boundingBox())!, (await receipt.boundingBox())!];
    expect(Math.abs(e.y - r.y), 'Receipt and Edit share a line').toBeLessThanOrEqual(1);
    expect(r.x + r.width, 'Receipt is left of Edit').toBeLessThanOrEqual(e.x);
    // The door is no longer under the row's text.
    await expect(page.locator('td:has([data-test="row-who"]) button')).toHaveCount(0);

    await edit.click();
    await expect(dialog(page)).toContainText('Edit expense');
  });

  test('Transactions: an expense\'s Receipt opens the receipt dialog for that expense', async ({ page }) => {
    const fake = await open(page);
    await page.locator('[data-test="expense-row"][data-txn="N26-E1"] [data-test="expense-receipt"]').click();
    await expect(dialog(page)).toContainText('20 Oct 2026 · €1,234.99 · Colorificio Esempio');
    expect(fake.requests.filter((r) => r.path === '/invoicing/expenses/101/receipt').length).toBeGreaterThan(0);
  });

  test('Book: Receipt and Edit leave the Out and description cells for the last column', async ({ page }) => {
    await open(page, 'Book');
    const income = page.locator('[data-test="book-row"][data-type="in"]').first();
    await expectDoorFlushRight(income, income.locator('[data-test="book-row-edit"]'), 'Book income row');
    await expect(income.locator('[data-test="book-expense-receipt"]')).toHaveCount(0);

    const out = page.locator('[data-test="book-row"][data-type="out"]').first();
    const edit = out.locator('[data-test="book-row-edit"]');
    const receipt = out.locator('[data-test="book-expense-receipt"]');
    await expectDoorFlushRight(out, edit, 'Book expense row');
    await expect(receipt).toHaveClass(/btn--secondary/);
    const [e, r] = [(await edit.boundingBox())!, (await receipt.boundingBox())!];
    expect(Math.abs(e.y - r.y), 'Receipt and Edit share a line').toBeLessThanOrEqual(1);
    expect(r.x + r.width, 'Receipt is left of Edit').toBeLessThanOrEqual(e.x);
    // The description and Out cells hold no button any more.
    await expect(page.locator('td:has([data-test="book-row-description"]) button')).toHaveCount(0);
    await expect(page.locator('td:has(.out-amount) button')).toHaveCount(0);

    await edit.click();
    await expect(dialog(page)).toContainText('Edit expense');
  });

  test('Clients: the last column\'s Edit is bordered', async ({ page }) => {
    await open(page, 'Clients');
    const row = page.locator('[data-test="client-row"][data-client-id="1"]');
    await expectDoorFlushRight(row, row.locator('[data-test="client-edit-1"]'), 'client row');
    await row.locator('[data-test="client-edit-1"]').click();
    await expect(dialog(page)).toContainText('Edit client');
  });

  test('Invoices: Open opens the invoice once, and the row still opens it', async ({ page }) => {
    const fake = await open(page, 'Invoices');
    const detail = () => fake.requests.filter((r) => r.method === 'GET' && r.path === '/invoicing/invoices/7').length;
    const row = page.locator('[data-test="invoice-row"][data-invoice-id="7"]');
    const door = row.locator('[data-test="invoice-open"]');
    await expectDoorFlushRight(row, door, 'invoice row');
    await expect(door).toHaveText('Open');

    await door.click();
    await expect(page.locator('[data-test="invoice-editor"][data-status="issued"]')).toBeVisible();
    // One open, not the button's and then the row's.
    expect(detail(), 'the invoice is read once').toBe(1);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('[data-test="invoice-editor"]')).toHaveCount(0);

    // The whole row is still a door.
    await row.locator('.invoice-identity').click();
    await expect(page.locator('[data-test="invoice-editor"][data-status="issued"]')).toBeVisible();
    expect(detail()).toBe(2);
  });

  test('at 1280 with the sidebar open every tab\'s table stays in its column and no cell is cut', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page);
    for (const tab of ['Transactions', 'Invoices', 'Book', 'Clients'] as const) {
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await expect(page.locator('table').first(), tab).toBeVisible();
      const report = await page.evaluate(() => {
        const main = document.querySelector('.page')!.getBoundingClientRect();
        const cut: string[] = [];
        let tables = 0;
        for (const table of Array.from(document.querySelectorAll('table'))) {
          const t = table.getBoundingClientRect();
          if (!t.width) continue;
          tables += 1;
          if (t.right > main.right + 0.5) cut.push(`table ends at ${Math.round(t.right)}, the page at ${Math.round(main.right)}`);
          for (const cell of Array.from(table.querySelectorAll('td, th'))) {
            const c = cell.getBoundingClientRect();
            // A button does not wrap, so in a column too narrow for it, it
            // either sticks out of its cell or cuts its own label.
            for (const el of Array.from(cell.querySelectorAll('button'))) {
              const b = el.getBoundingClientRect();
              if (!b.width) continue;
              const name = (el.textContent || '').trim();
              if (b.left < c.left - 0.5 || b.right > c.right + 0.5) cut.push(`"${name}" leaves its cell by ${Math.round(Math.max(c.left - b.left, b.right - c.right))}px`);
              if (el.scrollWidth > el.clientWidth + 1) cut.push(`"${name}" is cut: ${el.scrollWidth}px of label in ${el.clientWidth}px`);
            }
          }
        }
        return { tables, cut, sideways: document.documentElement.scrollWidth - window.innerWidth };
      });
      expect(report.tables, `${tab}: a table is shown`).toBeGreaterThan(0);
      expect(report.cut, `${tab} at 1280`).toEqual([]);
      expect(report.sideways, `${tab}: no sideways scroll`).toBeLessThanOrEqual(0);
    }
  });
});

test.describe('#11501 phone: a tap on the card opens it', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test('Clients: a tap on the card opens Edit client, and the card has no Edit button', async ({ page }) => {
    await open(page, 'Clients');
    const card = page.locator('[data-test="client-row"][data-client-id="1"]');
    await expect(card).toBeVisible();
    await expect(page.locator('[data-test^="client-edit-"]')).toHaveCount(0);
    await card.locator('strong').click();
    await expect(dialog(page)).toContainText('Edit client');
    await expect(dialog(page).getByLabel('Name')).toHaveValue('Galerie Nord Esempio');
  });

  test('Clients: a tap on the phone or Instagram link, or on a review flag\'s button, does not open the card', async ({ page }) => {
    await open(page, 'Clients');
    const card = page.locator('[data-test="client-row"][data-client-id="1"]');
    // A link keeps its own job. The navigation itself is stopped here, so the
    // page stays where the next assertion can read it.
    await page.evaluate(() => {
      document.addEventListener('click', (e) => { if ((e.target as Element).closest('a')) e.preventDefault(); });
    });
    await card.locator('[data-test="client-phone"]').click();
    await expect(dialog(page)).toHaveCount(0);
    await card.locator('[data-test="client-instagram"]').click();
    await expect(dialog(page)).toHaveCount(0);

    const flagged = page.locator('[data-test="client-row"][data-client-id="2"]');
    await flagged.locator('[data-test="client-not-same"]').click();
    await expect(flagged.locator('[data-test="client-look-alike"]')).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
  });

  test('Transactions: an expense card has Receipt, which opens the receipt and not the card', async ({ page }) => {
    await open(page);
    const card = page.locator('[data-test="expense-row"][data-txn="N26-E1"]');
    const receipt = card.locator('[data-test="expense-receipt"]');
    await expect(receipt).toHaveText('Receipt');
    await expect(card.locator('[data-test="expense-edit"]')).toHaveCount(0);
    await receipt.click();
    await expect(dialog(page)).toContainText('20 Oct 2026 · €1,234.99 · Colorificio Esempio');
    await expect(dialog(page)).not.toContainText('Edit expense');
    // A payment card has none.
    await expect(page.locator('[data-test="payment-row"] [data-test="expense-receipt"]')).toHaveCount(0);
  });

  test('Transactions and the Book: a tap on the card still opens it', async ({ page }) => {
    await open(page);
    await page.locator('[data-test="expense-row"][data-txn="N26-E1"] [data-test="row-who"]').click();
    await expect(dialog(page)).toContainText('Edit expense');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await page.getByRole('tab', { name: 'Book', exact: true }).click();
    await page.locator('[data-test="book-row"][data-type="out"] [data-test="book-card-who"]').first().click();
    await expect(dialog(page)).toContainText('Edit expense');
  });
});

// system_3 #11022 (UX walk AM5; design ack c72063): on a phone every card
// says at rest that it opens, with the tab's own door word in muted ink at
// the end of a line the card already has. It is part of the card's one tap.
test.describe('#11022 phone: every card says at rest that it opens', () => {
  const sameLine = async (a: Locator, b: Locator) => {
    const [ra, rb] = [(await a.boundingBox())!, (await b.boundingBox())!];
    // One line: the two boxes overlap vertically by most of the shorter one.
    const overlap = Math.min(ra.y + ra.height, rb.y + rb.height) - Math.max(ra.y, rb.y);
    return overlap >= 0.6 * Math.min(ra.height, rb.height);
  };
  const doorOf = (card: Locator) => card.locator('[data-test="card-door"]');

  for (const width of [390, 360]) {
    test(`at ${width}px every card on each tab carries its word, on its own line, never the amount's`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await open(page);
      const tx = page.locator('[data-test="payment-row"], [data-test="expense-row"]');
      expect(await tx.count()).toBeGreaterThan(1);
      for (const card of await tx.all()) {
        await expect(doorOf(card)).toHaveText('Edit');
        await expect(doorOf(card)).toHaveAttribute('aria-hidden', 'true');
        expect(await sameLine(doorOf(card), card.locator('[data-test="row-date-line"]')), 'Transactions: the date line').toBe(true);
        expect(await sameLine(doorOf(card), card.locator('[data-test="row-amount"]')), 'Transactions: not the amount line').toBe(false);
      }

      await page.getByRole('tab', { name: 'Book', exact: true }).click();
      const book = page.locator('[data-test="book-row"]:visible');
      expect(await book.count()).toBeGreaterThan(0);
      for (const card of await book.all()) {
        await expect(doorOf(card)).toHaveText('Edit');
        expect(await sameLine(doorOf(card), card.locator('.amount')), 'Book: not the amount line').toBe(false);
        // One anatomy with Transactions (system_3 #12287): the door ends the
        // date line, line 2, not the who line.
        expect(await sameLine(doorOf(card), card.locator('[data-test="book-card-date-line"]')), 'Book: the date line').toBe(true);
        expect(await sameLine(doorOf(card), card.locator('[data-test="book-card-who"]')), 'Book: not the who line').toBe(false);
      }

      await page.getByRole('tab', { name: 'Clients', exact: true }).click();
      const clients = page.locator('[data-test="client-row"]');
      expect(await clients.count()).toBeGreaterThan(0);
      for (const card of await clients.all()) {
        await expect(doorOf(card)).toHaveText('Edit');
        expect(await sameLine(doorOf(card), card.locator('strong').first()), 'Clients: the name line').toBe(true);
      }

      await page.getByRole('tab', { name: 'Invoices', exact: true }).click();
      const invoices = page.locator('[data-test="invoice-row"]');
      // The list says "Loading invoices…" until its read answers (system_3
      // #12316 ruling 6), so wait for the rows before counting them.
      await expect(invoices.first()).toBeVisible();
      expect(await invoices.count()).toBeGreaterThan(0);
      for (const card of await invoices.all()) {
        await expect(doorOf(card)).toHaveText('Open');
        // The door word sits with the status badge. An issued card's top line
        // is its number, badge and door; a draft's client has the top line
        // to itself and the badge with the door follows (system_3 #12280).
        expect(await sameLine(doorOf(card), card.locator('.badge').first()), 'Invoices: the badge line').toBe(true);
        const isDraft = (await card.getAttribute('data-status')) === 'draft';
        expect(await sameLine(doorOf(card), card.locator('.invoice-identity')), 'Invoices: the identity line').toBe(!isDraft);
        expect(await sameLine(doorOf(card), card.locator('.amount')), 'Invoices: not the amount line').toBe(false);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }

  test('a tap on the word opens what the card opens', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await doorOf(page.locator('[data-test="expense-row"][data-txn="N26-E1"]')).click();
    await expect(dialog(page)).toContainText('Edit expense');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await page.getByRole('tab', { name: 'Book', exact: true }).click();
    await doorOf(page.locator('[data-test="book-row"][data-type="out"]').first()).click();
    await expect(dialog(page)).toContainText('Edit expense');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await page.getByRole('tab', { name: 'Clients', exact: true }).click();
    await doorOf(page.locator('[data-test="client-row"][data-client-id="1"]')).click();
    await expect(dialog(page)).toContainText('Edit client');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    await page.getByRole('tab', { name: 'Invoices', exact: true }).click();
    await doorOf(page.locator('[data-test="invoice-row"]').first()).click();
    await expect(page.locator('[data-test="invoice-editor"]')).toBeVisible();
  });

  test('above 640px no word is added', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page);
    await expect(page.locator('[data-test="card-door"]')).toHaveCount(0);
    for (const tab of ['Book', 'Clients', 'Invoices'] as const) {
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await expect(page.locator('[data-test="card-door"]')).toHaveCount(0);
    }
  });
});

// system_3 #11664 (design ruling on #11663, a dated note on §3.121): below
// 768px a bar of the page's own surface sits behind the fixed menu button, so
// a scrolled list no longer shows through it. No line at rest; a 1px line at
// its foot once something has scrolled under it.
test.describe('#11664 the phone menu button has a bar behind it', () => {
  const bar = (page: Page) => page.locator('[data-test="mobile-topbar"]');
  const toggle = (page: Page) => page.locator('.mobile-menu-toggle');
  // What is painted at a point: the top element's own data-test, or its tag.
  const topAt = (page: Page, x: number, y: number) =>
    page.evaluate(([px, py]) => {
      const el = document.elementFromPoint(px, py);
      return el ? el.getAttribute('data-test') || (el.closest('.mobile-menu-toggle') ? 'toggle' : el.className || el.tagName) : null;
    }, [x, y]);

  for (const [w, h] of [[390, 844], [360, 780]] as const) {
    test(`at ${w}x${h}: scrolled so a card's top is at y 20, only the bar and the button show in its 58px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await open(page);
      const box = (await bar(page).boundingBox())!;
      expect([box.y, box.height, box.width]).toEqual([0, 58, w]);
      // Room below the list, as a longer list has, so a card can reach y 20.
      await page.evaluate(() => document.querySelector('.app-main')!.appendChild(Object.assign(document.createElement('div'), { style: 'height: 1500px' })));
      const card = page.locator('[data-test="payment-row"], [data-test="expense-row"]').nth(1);
      // The card's natural top is a fractional CSS value (subpixel layout), and
      // scrollBy truncates a fractional delta toward zero rather than rounding
      // it (#15436): scrolling by (top - 20) left a whole pixel short under
      // WebKit. Round the delta first, so the scroll lands on the CSS pixel
      // nearest the target instead of one short of it.
      await card.evaluate((el) => window.scrollBy(0, Math.round(el.getBoundingClientRect().top - 20)));
      await expect.poll(() => card.evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBe(20);
      for (const x of [20, 100, w / 2, w - 20]) {
        for (const y of [20, 40, 56]) {
          expect(['mobile-topbar', 'toggle'], `${x},${y}`).toContain(await topAt(page, x, y));
        }
      }
      // The button is whole, on top.
      const t = (await toggle(page).boundingBox())!;
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y + t.height).toBeLessThanOrEqual(58);
      expect(await topAt(page, t.x + t.width / 2, t.y + t.height / 2)).toBe('toggle');
      // The line shows once scrolled.
      expect(await bar(page).evaluate((el) => getComputedStyle(el).borderBottomColor)).not.toBe('rgba(0, 0, 0, 0)');
    });
  }

  test('at rest at the top of the page the first screen is pixel for pixel as without the bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(await bar(page).evaluate((el) => getComputedStyle(el).borderBottomColor)).toBe('rgba(0, 0, 0, 0)');
    // `animations: 'disabled'` ends every running transition before each
    // capture. Without it the two captures caught first paint's colour
    // transitions (a card's border, under the bar's foot) at two moments and
    // differed by 1-7 per channel below the bar, in most runs (system_3 #12112).
    // The button is masked in both captures. Its word "Menu" (#12891) is text
    // on a fixed layer: over the opaque bar Chromium draws it with LCD
    // antialiasing, without the bar in grayscale, so its own pixels differ
    // while nothing else on the screen does. The claim here is about the bar.
    const shot = { clip: { x: 0, y: 0, width: 390, height: 120 }, animations: 'disabled', mask: [toggle(page)] } as const;
    const withBar = await page.screenshot(shot);
    await bar(page).evaluate((el) => ((el as HTMLElement).style.display = 'none'));
    const withoutBar = await page.screenshot(shot);
    expect(withBar.equals(withoutBar)).toBe(true);
  });

  test('the drawer and a modal cover the bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await page.evaluate(() => document.querySelector('.app-main')!.appendChild(Object.assign(document.createElement('div'), { style: 'height: 1500px' })));
    await page.locator('[data-test="payment-row"]').first().evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 20));
    await toggle(page).click();
    await expect(page.locator('.mobile-overlay')).toBeVisible();
    // Right of the drawer the scrim is on top; over the drawer, the drawer.
    expect(await topAt(page, 380, 30)).not.toBe('mobile-topbar');
    expect(await topAt(page, 120, 30)).not.toBe('mobile-topbar');
    await toggle(page).click();
    await page.locator('[data-test="expense-row"]').first().locator('[data-test="row-who"]').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    for (const x of [20, 195, 370]) expect(await topAt(page, x, 30), `${x}`).not.toBe('mobile-topbar');
  });

  for (const [w, h] of [[390, 844], [360, 780]] as const) {
    test(`at ${w}x${h} with a card ticked, the top bar and the selection bar take at most a quarter of the screen`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await open(page);
      await page.locator('[data-test="payment-row"]').first().locator('[data-test="payment-select"]').check();
      const sel = (await page.locator('.selection-bar').boundingBox())!;
      const top = (await bar(page).boundingBox())!;
      const share = (top.height + sel.height) / h;
      console.log(`#11664 ${w}x${h}: top bar ${top.height}px + selection bar ${Math.round(sel.height * 10) / 10}px = ${Math.round(share * 1000) / 10}% of ${h}px`);
      expect(share).toBeLessThanOrEqual(0.25);
    });
  }

  test('above 767px there is no bar', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await open(page);
    await expect(bar(page)).toHaveCount(0);
  });
});

// system_3 #11627 (design spec from #11622, §3.165): Transactions declares
// "Who and what for" its identity column and Amount its figure, so where that
// column cannot keep 24ch the table shows the design system's card list; and
// Clients' last column has a fixed 5.5rem, so its Edit stays in the list.
// Widths are viewports with the sidebar open (200px).
test.describe('#11627 Transactions and Clients between the phone and the wide screen', () => {
  test.skip(({ isMobile }) => isMobile, 'viewport widths over 640px; a phone has the tab\'s own cards');

  const txTable = (page: Page) => page.locator('[data-test="payments-panel"] table').first();
  const isCards = (table: Locator) => table.evaluate((el) => el.classList.contains('data-table--cards'));
  const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  test('at 1024 Transactions shows cards, each with its controls and its door', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await open(page);
    await expect.poll(() => isCards(txTable(page))).toBe(true);
    const payment = page.locator('[data-test="payment-row"][data-txn="PP-P1"]');
    // "Who and what for" leads the card, Amount top-right.
    await expect(payment.locator('.data-table__card-cell--identity')).toContainText('Galerie Nord Esempio');
    await expect(payment.locator('.data-table__card-cell--figure')).toContainText('1,200.00');
    await expect(payment.locator('[data-test="payment-select"]')).toBeVisible();
    await expect(payment.locator('[data-test="payment-category"]')).toBeVisible();
    await expect(payment.locator('[data-test="row-generate"]')).toBeVisible();
    await expect(payment.locator('[data-test="payment-edit"]')).toBeVisible();
    const expense = page.locator('[data-test="expense-row"][data-txn="N26-E1"]');
    await expect(expense.locator('[data-test="expense-receipt"]')).toBeVisible();
    await expect(expense.locator('[data-test="expense-edit"]')).toBeVisible();
    expect(await noSidewaysScroll(page)).toBe(true);
  });

  for (const width of [1280, 1440]) {
    test(`at ${width} Transactions shows the table, "Who and what for" at least 24ch`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page);
      await expect.poll(() => isCards(txTable(page))).toBe(false);
      const who = page.locator('[data-test="payment-row"][data-txn="PP-P1"] td.data-table__td--identity');
      const fit = await who.evaluate((el) => ({ width: el.getBoundingClientRect().width, floor: parseFloat(getComputedStyle(el).minWidth) }));
      console.log(`#11627 at ${width}px: "Who and what for" ${fit.width.toFixed(1)}px, 24ch ${fit.floor.toFixed(1)}px`);
      expect(fit.floor).toBeGreaterThan(100);
      expect(fit.width).toBeGreaterThanOrEqual(fit.floor - 0.5);
      expect(await noSidewaysScroll(page)).toBe(true);
    });
  }

  for (const width of [700, 1024]) {
    test(`at ${width} every client's Edit is inside the list's box`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, 'Clients');
      const edit = page.locator('[data-test="client-edit-1"]');
      await expect(edit).toBeVisible();
      const r = await edit.evaluate((el) => {
        const box = el.closest('.data-table__scroll') || el.closest('table')!.parentElement!;
        const b = el.getBoundingClientRect();
        const x = box.getBoundingClientRect();
        return { right: b.right, boxRight: x.right, left: b.left, boxLeft: x.left };
      });
      expect(r.right, `Edit ends at ${r.right.toFixed(1)}, the box at ${r.boxRight.toFixed(1)}`).toBeLessThanOrEqual(r.boxRight + 0.5);
      expect(r.left).toBeGreaterThanOrEqual(r.boxLeft - 0.5);
      expect(await noSidewaysScroll(page)).toBe(true);
    });
  }
});
