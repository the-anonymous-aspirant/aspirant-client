import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';

/** Namesakes on screen (system_3 #12393-B1, rulings 1, 2, 3 and 8): two
 *  clients called Mara Esempio, two different people. Wherever the app shows
 *  or offers one of them it writes the name and a second fact in round
 *  brackets, so ze can tell which one it is. The fact is only shown: no
 *  request body carries it. Every call is answered by an in-memory fake,
 *  behind a catch-all /api/ → 404 registered FIRST. Every name is invented. */

type Json = Record<string, any>;

const client = (id: number, name: string, over: Json = {}): Json => ({
  id, name, address: '', email: '', paypal_email: '', iban: '', notes: '', phone: '', instagram_url: '', telegram_url: '',
  created_at: '2026-03-12T10:00:00Z', updated_at: '2026-03-12T10:00:00Z', ...over,
});

// Ruling 2's first example book: the first has an address and an email, the
// second nothing, so both are written by row a. Luca has no namesake.
const BOOK = (): Json[] => [
  client(1, 'Mara Esempio', { address: 'Hauptstraße 5\n10115 Berlin', email: 'mara@post.example' }),
  client(2, 'Mara Esempio', { created_at: '2026-11-24T10:00:00Z' }),
  client(3, 'Luca Beispiel', { address: 'Weg 3' }),
];
const FIRST = 'Mara Esempio (Hauptstraße 5)';
const SECOND = 'Mara Esempio (no postal address)';

const pay = (over: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: '', note: 'Porträt',
  source: 'manual', entry: 'manual', category: 'paid_work', client_id: null, on_invoice: false, on_issued_invoice: false,
  invoice: null, removed_at: null, created_at: '2026-11-10T10:00:00Z', gross_cents: 30000, ...over,
});

const PAYMENTS = (): Json[] => [
  // The payer is the first Mara Esempio's own name: today's rule would print
  // no client, and the name alone cannot say which.
  pay({ id: 1, transaction_id: 'M-first', method: 'cash', paid_on: '2026-11-20T00:00:00Z', sender_name: 'Mara Esempio', client_id: 1 }),
  // An import from the bank with no client yet, and its history.
  pay({ id: 2, transaction_id: 'N26-imp', source: 'n26', entry: 'import', paid_on: '2026-11-18T00:00:00Z', sender_name: 'MARA ESEMPIO', reference: 'N26-REF-9', category: 'uncategorised' }),
  // A client with no namesake whose name is the payer's: still printed once.
  pay({ id: 3, transaction_id: 'M-luca', method: 'cash', paid_on: '2026-11-16T00:00:00Z', sender_name: 'Luca Beispiel', client_id: 3 }),
];

const EVENTS: Json[] = [
  { id: 21, created_at: '2026-11-19T09:30:00Z', action: 'categorise', entity_type: 'payment', entity_id: 2, details: '{"before":{"client_id":1},"after":{"client_id":2}}' },
];

interface Fake {
  clients: Json[];
  payments: Json[];
  invoices: Json[];
  requests: { method: string; path: string; body: string }[];
}

const newFake = (over: Partial<Fake> = {}): Fake => ({ clients: BOOK(), payments: PAYMENTS(), invoices: [], requests: [], ...over });

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const sameName = (s: string): string =>
  String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[.,\-'’]/g, ' ').split(/\s+/).filter(Boolean).join(' ');

function detailOf(fake: Fake, inv: Json): Json {
  const payments = fake.payments.filter((p) => inv.payment_ids.includes(p.id));
  return {
    invoice: inv,
    line_items: payments.map((p, i) => ({ id: inv.id * 100 + i, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents })),
    payments, warnings: [], client_name: inv.client_name, restorable_payment_ids: [],
  };
}

async function open(page: Page, fake: Fake, tab: 'Transactions' | 'Clients' | 'Invoices' | 'Book', width = 1440, fixedClock = true): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  if (fixedClock) await page.clock.setFixedTime(new Date('2026-11-25T12:00:00Z'));
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '' });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, has_logo: false, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: url.searchParams.get('removed') ? [] : fake.payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payers/candidates') return json(route, 200, { payers: [] });
    if (path === '/invoicing/paypal-rows' && method === 'GET') return json(route, 200, { rows: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [] });
    if (path === '/invoicing/audit-events') {
      const id = Number(url.searchParams.get('entity_id'));
      return json(route, 200, { events: EVENTS.filter((e) => e.entity_type === url.searchParams.get('entity_type') && e.entity_id === id) });
    }
    if (path === '/invoicing/invoices' && method === 'GET') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: fake.invoices.filter((i) => !status || i.status === status) });
    }
    if (path === '/invoicing/invoices/generate' && method === 'POST') {
      return json(route, 201, { invoices: fake.invoices.filter((i) => i.status === 'draft').map((i) => detailOf(fake, i)), skipped: [] });
    }
    const inv = /^\/invoicing\/invoices\/(\d+)$/.exec(path);
    if (inv) {
      const found = fake.invoices.find((i) => i.id === Number(inv[1]));
      if (!found) return json(route, 404, { error: { code: 'not_found', message: 'Invoice not found' } });
      if (method === 'PUT') Object.assign(found, JSON.parse(req.postData() || '{}'));
      return json(route, 200, detailOf(fake, found));
    }
    if (path === '/invoicing/payments/manual' && method === 'POST') {
      // The server's one-transaction add: a new_client_name gets a client
      // back, stored as sent, and the book now holds it.
      const posted = JSON.parse(req.postData() || '{}');
      const payment = pay({ ...posted, id: 41, transaction_id: 'M-41', client_id: null });
      fake.payments.push(payment);
      const body: Json = { payment };
      if (posted.new_client_name) {
        const created = client(41, posted.new_client_name, { created_at: '2026-11-25T12:00:00Z' });
        fake.clients.push(created);
        payment.client_id = created.id;
        body.client = created;
      }
      return json(route, 201, body);
    }
    const patch = /^\/invoicing\/payments\/(\d+)$/.exec(path);
    if (patch && method === 'PATCH') {
      const p = fake.payments.find((x) => x.id === Number(patch[1]))!;
      Object.assign(p, JSON.parse(req.postData() || '{}'));
      return json(route, 200, { payment: p });
    }
    const put = /^\/invoicing\/clients\/(\d+)$/.exec(path);
    if ((path === '/invoicing/clients' && method === 'POST') || (put && method === 'PUT')) {
      const id = put ? Number(put[1]) : 0;
      const before = fake.clients.find((c) => c.id === id);
      const body = JSON.parse(req.postData() || '{}');
      const name = String(body.name || '').trim();
      // aspirant-server's rule: the first in the book that is the same, the
      // client being edited left out, and only when the name changes.
      if (!body.confirm_second_client && (!before || name !== before.name)) {
        const other = fake.clients.find((c) => c.id !== id && sameName(c.name) === sameName(name));
        if (other) return json(route, 409, { error: { code: 'client_exists', message: `${other.name} is already in your client book` }, client: other });
      }
      const { confirm_second_client: _, ...stored } = body;
      if (before) {
        Object.assign(before, stored, { name });
        return json(route, 200, { client: before });
      }
      const created = client(100 + fake.clients.length, name, { ...stored, name });
      fake.clients.push(created);
      return json(route, 201, { client: created });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  if (tab !== 'Transactions') await page.getByRole('tab', { name: tab }).click();
}

const row = (page: Page, txn: string) => page.locator(`[data-test="payment-row"][data-txn="${txn}"]`);
const narrowOf = (page: Page) => page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);

async function openEdit(page: Page, txn: string) {
  const r = row(page, txn);
  if (await narrowOf(page)) await r.locator('[data-test="row-who"]').click();
  else await r.locator('[data-test="payment-edit"]').click();
  const dialog = page.getByRole('dialog', { name: 'Edit payment', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

// Nothing shown is ever sent: no write carries a round bracket.
const expectNoLabelSent = (fake: Fake) => {
  for (const r of fake.requests.filter((x) => x.method !== 'GET')) expect(r.body, `${r.method} ${r.path}`).not.toContain('(');
};

test.describe('#12393-B1 Transactions', () => {
  test('desktop: a namesake is written by its label on the client line, even when its name is the payer\'s', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Transactions', 1440);
    await expect(row(page, 'M-first').locator('[data-test="row-detail"] [data-test="row-client"]')).toHaveText(`Client: ${FIRST}`);
    // A client with no namesake keeps #12287's rule: its name is the payer's, so it is printed once.
    await expect(row(page, 'M-luca').locator('[data-test="row-detail"] [data-test="row-client"]')).toHaveCount(0);
    await expect(row(page, 'N26-imp').locator('[data-test="row-detail"] [data-test="row-client"]')).toHaveText('No client');
  });

  test('phone: the card reads "Paid work · Mara Esempio (Hauptstraße 5)"', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Transactions', 390);
    const line = row(page, 'M-first').locator('[data-test="row-category-client"]');
    await expect(line.locator('[data-test="row-category"]')).toHaveText('Paid work');
    await expect(line.locator('[data-test="row-client"]')).toHaveText(FIRST);
    expect(((await line.textContent()) || '').replace(/\s+/g, ' ')).toContain(`Paid work · ${FIRST}`);
    await expect(row(page, 'M-luca').locator('[data-test="row-category-client"] [data-test="row-client"]')).toHaveCount(0);
  });
});

test.describe('#12393-B1 Transactions and the Book, guards and the Book card', () => {
  test('one Mara Esempio, linked and paying: the row and the card write no client, as today (c88391)', async ({ page }) => {
    const fake = newFake({ clients: [BOOK()[0], BOOK()[2]] });
    await open(page, fake, 'Transactions', 1440);
    await expect(row(page, 'M-first').locator('[data-test="row-detail"] [data-test="row-client"]')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 900 });
    await expect(row(page, 'M-first').locator('[data-test="row-category-client"] [data-test="row-client"]')).toHaveCount(0);
  });

  test('the Book\'s card writes a namesake by its label, by Transactions\' rule', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Book', 390);
    const card = page.locator('[data-test="book-row"]', { hasText: 'Mara Esempio' }).first();
    await expect(card.locator('[data-test="book-card-client"]')).toHaveText(FIRST);
    await expect(page.locator('[data-test="book-row"]', { hasText: 'Luca Beispiel' }).first().locator('[data-test="book-card-client"]')).toHaveCount(0);
  });
});

test.describe('#12393-B1 "Added … to your client book."', () => {
  test('a client "Paid by" adds with a hidden character is a namesake, and the line writes its label', async ({ page }) => {
    // The server's "the same" keeps U+200B, so it adds this client; "read
    // alike" drops it, so the new client and the first are namesakes.
    // #12393-B2 (ruling 4, step 1 by "read alike") changes how this client
    // comes about: with the first Mara Esempio in the page's book, "Paid by"
    // now takes the typed name as that client. So the first is added
    // elsewhere after the page read its book, and "Paid by" sees a new name.
    const fake = newFake({ clients: [BOOK()[2]] });
    // The real clock: under a fixed one the hand-entry dialog never opened.
    await open(page, fake, 'Transactions', 1440, false);
    fake.clients = [BOOK()[0], BOOK()[2]];
    await openWaysIn(page);
    await page.locator('[data-test="manual-new"]').click();
    await page.locator('[data-test="manual-payer"]').fill('Mara\u200b Esempio');
    await page.locator('[data-test="manual-date"]').fill('2026-11-24');
    await page.locator('[data-test="manual-amount"]').fill('120');
    await expect(page.locator('[data-test="manual-payer-line"]')).toHaveText('Not in your client book yet: Save adds it.');
    await page.locator('[data-test="manual-save"]').click();
    const manualPosts = () => fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/payments/manual');
    await expect.poll(() => manualPosts().length).toBe(1);
    const posts = manualPosts();
    expect(JSON.parse(posts[0].body).new_client_name).toBe('Mara\u200b Esempio');
    await expect(page.locator('[data-test="manual-summary-client-added"]')).toHaveText(`Added Mara\u200b Esempio (no postal address) to your client book.`);
  });
});

test.describe('#12393-B1 Edit payment', () => {
  for (const width of [1440, 390]) {
    test(`the "Client" select offers both by their labels, sends only the id, and the history names both (${width})`, async ({ page }) => {
      const fake = newFake();
      await open(page, fake, 'Transactions', width);
      const dialog = await openEdit(page, 'N26-imp');
      await dialog.locator('[data-test="edit-history-summary"]').click();
      await expect(dialog.locator('[data-test="edit-history-line"]')).toContainText([`Client: ${FIRST} → ${SECOND}`]);
      await dialog.locator('[data-test="edit-client"]').click();
      await expect(page.getByRole('option', { name: FIRST, exact: true })).toBeVisible();
      await expect(page.getByRole('option', { name: 'Luca Beispiel', exact: true })).toBeVisible();
      await page.getByRole('option', { name: SECOND, exact: true }).click();
      await expect(dialog.locator('[data-test="edit-client"]')).toContainText(SECOND);
      await dialog.getByRole('button', { name: 'Save changes' }).click();
      await expect(dialog).toBeHidden();
      const patches = fake.requests.filter((r) => r.method === 'PATCH').map((r) => JSON.parse(r.body));
      expect(patches).toEqual([{ client_id: 2 }]);
      expectNoLabelSent(fake);
    });
  }

  test('typing "haupt" in the "Client" select lists the first Mara Esempio by its label', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Transactions', 1440);
    const dialog = await openEdit(page, 'N26-imp');
    await dialog.locator('[data-test="edit-client"]').click();
    await page.locator('.select__search-input:visible').fill('haupt');
    await expect(page.getByRole('option')).toHaveText([FIRST]);
  });

  test('the labels follow the book: when the second gets the first\'s address and both have emails, both are written by email', async ({ page }) => {
    const clients = BOOK();
    clients[1] = { ...clients[1], address: clients[0].address, email: 'mara.jr@post.example' };
    const fake = newFake({ clients });
    await open(page, fake, 'Transactions', 1440);
    const dialog = await openEdit(page, 'N26-imp');
    await dialog.locator('[data-test="edit-client"]').click();
    await expect(page.getByRole('option', { name: 'Mara Esempio (mara@post.example)', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Mara Esempio (mara.jr@post.example)', exact: true })).toBeVisible();
  });
});

test.describe('#12393-B1 a draft', () => {
  const draft = (id: number, clientId: number, paymentIds: number[]) => ({
    id, status: 'draft', client_id: clientId, client_name: 'Mara Esempio', invoice_number: null, number: null, issue_date: null,
    service_date_from: '2026-11-20T00:00:00Z', service_date_to: '2026-11-20T00:00:00Z', vat_rate_bp: 0, total_cents: 30000,
    currency: 'EUR', payment_ids: paymentIds,
  });

  test('a review run of two drafts for the two namesakes gives two titles; the address sentence keeps the name', async ({ page }) => {
    const payments = [
      pay({ id: 1, transaction_id: 'M-first', method: 'cash', paid_on: '2026-11-20T00:00:00Z', sender_name: 'Mara Esempio', client_id: 1 }),
      pay({ id: 4, transaction_id: 'M-second', method: 'cash', paid_on: '2026-11-21T00:00:00Z', sender_name: 'Mara Esempio', client_id: 2, gross_cents: 30000 }),
    ];
    const fake = newFake({ payments, invoices: [draft(10, 1, [1]), draft(11, 2, [4])] });
    await open(page, fake, 'Invoices', 1440);
    await page.locator('[data-test="generate-invoices"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Invoice 1 / 2 · ${FIRST}`);
    await dialog.locator('[data-test="draft-client"]').click();
    await expect(page.getByRole('option', { name: FIRST, exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: SECOND, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await dialog.locator('[data-test="review-later"]').click();
    await expect(dialog).toContainText(`Invoice 2 / 2 · ${SECOND}`);
    // Over €250 gross with no address: the sentence names the client, no bracket.
    await expect(dialog.locator('[data-test="draft-no-address-text"]')).toContainText("it must name Mara Esempio's postal address.");
    await expect(dialog.locator('[data-test="draft-no-address-text"]')).not.toContainText('(');
    expectNoLabelSent(fake);
  });
});

test.describe('#12393-B1 Clients', () => {
  test('the review sentence, each "Looks like …" and the pair\'s hide button carry the labels', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Clients', 1440);
    await expect(page.locator('[data-test="clients-review-sentence"]').first()).toHaveText(`2 clients look like the same person: ${FIRST} and ${SECOND}.`);
    const flagOf = (id: number) => page.locator(`[data-test="client-row"][data-client-id="${id}"]:visible [data-test="client-look-alike"]`);
    await expect(flagOf(1)).toContainText(`Looks like ${SECOND}`);
    await expect(flagOf(2)).toContainText(`Looks like ${FIRST}`);
    await expect(flagOf(1).locator('[data-test="client-not-same"]')).toHaveAccessibleName(`Hide this flag on this device: ${FIRST} and ${SECOND}`);
    await expect(flagOf(2).locator('[data-test="client-not-same"]')).toHaveAccessibleName(`Hide this flag on this device: ${FIRST} and ${SECOND}`);
  });

  test('phone: a namesake\'s card is named "Edit client" with its label', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Clients', 390);
    await expect(page.locator('[data-test="client-row"][data-client-id="2"] [data-test="card-body"]')).toHaveAccessibleName(`Edit client ${SECOND}`);
    await expect(page.locator('[data-test="client-row"][data-client-id="3"] [data-test="card-body"]')).toHaveAccessibleName('Edit client Luca Beispiel');
  });

  test('Add client with two in the book names the first by its label, "Open" too, and the primary reads "Add another"', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Clients', 1440);
    await page.locator('[data-test="client-add"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.locator('[data-test="client-name-input"]').fill('Mara Esempio');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toContainText(`${FIRST} is already in your client book.`);
    await expect(page.locator('[data-test="client-name-open"]')).toHaveAccessibleName(`Open ${FIRST}`);
    await expect(page.locator('[data-test="client-save"]')).toHaveText('Add another Mara Esempio');
    expectNoLabelSent(fake);
  });

  test('a rename to the name of two clients reads "Save as another"', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Clients', 1440);
    await page.locator('[data-test="client-row"][data-client-id="3"]:visible').locator('[data-test="client-edit-3"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.locator('[data-test="client-name-input"]').fill('Mara Esempio');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toContainText(`${FIRST} is already in your client book.`);
    await expect(page.locator('[data-test="client-save"]')).toHaveText('Save as another Mara Esempio');
  });

  test('a rename of one of two namesakes leaves it out of the count: "Save as a second" (T4)', async ({ page }) => {
    const fake = newFake();
    await open(page, fake, 'Clients', 1440);
    await page.locator('[data-test="client-row"][data-client-id="2"]:visible').locator('[data-test="client-edit-2"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.locator('[data-test="client-name-input"]').fill('Mara  Esempio.');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toContainText(`${FIRST} is already in your client book.`);
    await expect(page.locator('[data-test="client-save"]')).toHaveText('Save as a second Mara  Esempio.');
    expectNoLabelSent(fake);
  });

  test('with one in the book the question reads as before: the name, and "Add a second"', async ({ page }) => {
    const fake = newFake({ clients: [BOOK()[0], BOOK()[2]] });
    await open(page, fake, 'Clients', 1440);
    await page.locator('[data-test="client-add"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.locator('[data-test="client-name-input"]').fill('Mara Esempio');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toContainText('Mara Esempio is already in your client book.');
    await expect(page.locator('[data-test="client-save"]')).toHaveText('Add a second Mara Esempio');
  });
});

test.describe('#12393-B1 a book with no namesakes', () => {
  test('nothing is bracketed anywhere', async ({ page }) => {
    const fake = newFake({ clients: [BOOK()[0], BOOK()[2]] });
    await open(page, fake, 'Transactions', 1440);
    const dialog = await openEdit(page, 'N26-imp');
    await dialog.locator('[data-test="edit-client"]').click();
    await expect(page.getByRole('option', { name: 'Mara Esempio', exact: true })).toBeVisible();
    await expect(page.getByRole('option').filter({ hasText: '(' })).toHaveCount(0);
  });
});
