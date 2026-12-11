import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';

/** "Paid by" with namesakes (system_3 #12393-B2, rulings 4, 5 and 8): two
 *  clients called Mara Esempio, two different people. The list writes each
 *  by its label and a pick writes the name; the name alone asks which one; the
 *  dialog holds the client picked, and Save sends its id. No request body
 *  carries a label. Every call is answered by an in-memory fake, behind a
 *  catch-all /api/ → 404 registered FIRST. Every name is invented. */

type Json = Record<string, any>;

const client = (id: number, name: string, over: Json = {}): Json => ({
  id, name, address: '', email: '', paypal_email: '', iban: '', notes: '', phone: '', instagram_url: '', telegram_url: '',
  created_at: '2026-03-12T10:00:00Z', updated_at: '2026-03-12T10:00:00Z', ...over,
});

// The spec's acceptance book: one at "Hauptstraße 5\n10115 Berlin", one with
// nothing, so both are written by row a. Luca has no namesake.
const BOOK = (): Json[] => [
  client(1, 'Mara Esempio', { address: 'Hauptstraße 5\n10115 Berlin' }),
  client(2, 'Mara Esempio', { created_at: '2026-11-24T10:00:00Z' }),
  client(3, 'Luca Beispiel', { address: 'Weg 3' }),
];
const FIRST = 'Mara Esempio (Hauptstraße 5)';
const SECOND = 'Mara Esempio (no postal address)';

const pay = (over: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: 'cash', note: 'Porträt',
  source: 'manual', entry: 'manual', category: 'paid_work', client_id: null, on_invoice: false, on_issued_invoice: false,
  invoice: null, removed_at: null, created_at: '2026-11-10T10:00:00Z', gross_cents: 30000, paid_on: '2026-11-20T00:00:00Z', ...over,
});

interface Fake {
  clients: Json[];
  /** Clients the server holds that its read of the book does not return: a
   *  new client name the same as one of these is refused with client_exists. */
  hidden: Json[];
  payments: Json[];
  requests: { method: string; path: string; body: string }[];
}

const newFake = (over: Partial<Fake> = {}): Fake => ({ clients: BOOK(), hidden: [], payments: [], requests: [], ...over });

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// The server's "the same" for a new client's name (aspirant-server
// normalisePayerName, enough of it for these names).
const sameName = (s: string): string =>
  String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’]/g, '').replace(/[.,-]/g, ' ').split(/\s+/).filter(Boolean).join(' ');

// The server's refusals for a payment's client, as it words them.
function refusal(fake: Fake, body: Json): [number, Json] | null {
  if (body.client_id && !fake.clients.some((c) => c.id === body.client_id)) {
    return [422, { error: { code: 'no_such_client', field: 'client_id', message: 'client_id does not name a client' } }];
  }
  if (body.new_client_name) {
    const exists = [...fake.clients, ...fake.hidden].find((c) => sameName(c.name) === sameName(body.new_client_name));
    if (exists) return [409, { error: { code: 'client_exists', message: `${exists.name} is already in your client book` }, client: { id: exists.id, name: exists.name } }];
  }
  return null;
}

let current: Fake | null = null;

async function open(page: Page, fake: Fake, width = 1440): Promise<void> {
  current = fake;
  await page.setViewportSize({ width, height: 900 });
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '' });
    const body = req.postData() ? JSON.parse(req.postData() || '{}') : {};
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, has_logo: false, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: url.searchParams.get('removed') ? [] : fake.payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payers/candidates') return json(route, 200, { payers: [] });
    if (path === '/invoicing/paypal-rows' && method === 'GET') return json(route, 200, { rows: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [] });
    if (path === '/invoicing/payments/manual' && method === 'POST') {
      const refused = refusal(fake, body);
      if (refused) return json(route, refused[0], refused[1]);
      const payment = pay({ ...body, id: 41, transaction_id: 'M-41' });
      fake.payments.push(payment);
      return json(route, 201, { payment });
    }
    const m = /^\/invoicing\/payments\/(\d+)$/.exec(path);
    if (m && method === 'PATCH') {
      const refused = refusal(fake, body);
      if (refused) return json(route, refused[0], refused[1]);
      const p = fake.payments.find((x) => x.id === Number(m[1]))!;
      Object.assign(p, body);
      return json(route, 200, { payment: p });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

async function openNew(page: Page) {
  await openWaysIn(page);
  await page.locator('[data-test="manual-new"]').click();
  await page.locator('[data-test="manual-date"]').fill('2026-11-20');
  await page.locator('[data-test="manual-amount"]').fill('300');
}

async function openEdit(page: Page, txn: string) {
  const row = page.locator(`[data-test="payment-row"][data-txn="${txn}"]`);
  const narrow = await page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);
  if (narrow) await row.locator('[data-test="row-who"]').click();
  else await row.locator('[data-test="payment-edit"]').click();
  await expect(page.getByRole('dialog', { name: 'Edit payment', exact: true })).toBeVisible();
}

const payerField = (page: Page) => page.locator('[data-test="manual-payer"]');
const options = (page: Page) => page.getByRole('dialog').getByRole('listbox', { name: 'Suggestions' }).getByRole('option');
const line = (page: Page) => page.locator('[data-test="manual-payer-line"]');
const wayOut = (page: Page) => page.locator('[data-test="manual-payer-way-out"]');
const choices = (page: Page) => page.locator('[data-test="manual-payer-choices"] button');
const payerError = (page: Page) => page.locator('[data-test="manual-payer-error"]');
const saveButton = (page: Page) => page.locator('[data-test="manual-save"]');
const writes = (fake: Fake) => fake.requests.filter((r) => r.method === 'POST' || r.method === 'PATCH');
const bodyOf = (r: { body: string }) => JSON.parse(r.body || '{}');
const clientReads = (fake: Fake) => fake.requests.filter((r) => r.method === 'GET' && r.path === '/invoicing/clients').length;
const QUESTION = 'This name fits more than one client in your book:';
const WAY_OUT = 'If this is someone else, add them on Clients first.';

// Nothing stores the label: across every test here, no request body holds a
// round bracket (#12393 acceptance).
test.afterEach(() => {
  const bodies = (current?.requests || []).map((r) => r.body).filter(Boolean);
  for (const b of bodies) expect(b, b).not.toContain('(');
  current = null;
});

test.describe('#12393-B2 "Paid by"', () => {
  test('the list writes each namesake by its label; guard: "haupt" lists neither', async ({ page }) => {
    await open(page, newFake());
    await openNew(page);
    await payerField(page).fill('Mara');
    await expect(options(page)).toHaveText([FIRST, SECOND]);
    // "Paid by" narrows by the name only (ruling 3): passes today too.
    await payerField(page).fill('haupt');
    await expect(options(page)).toHaveCount(0);
  });

  test('a pick of the second writes the name, names it on the line, and Save sends its id', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('Mara');
    await options(page).filter({ hasText: SECOND }).click();
    await expect(payerField(page)).toHaveValue('Mara Esempio');
    await expect(line(page)).toHaveText(`In your client book: ${SECOND}.`);
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(bodyOf(writes(fake)[0])).toMatchObject({ client_id: 2, sender_name: 'Mara Esempio' });
  });

  test('the name typed asks which one, with the way out and no "Add"; a press then Save sends that id', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('Mara Esempio');
    await expect(line(page)).toHaveText(QUESTION);
    await expect(choices(page)).toHaveText([`Use ${FIRST}`, `Use ${SECOND}`]);
    await expect(wayOut(page)).toHaveText(WAY_OUT);
    await expect(page.locator('[data-test="manual-payer-add-new"]')).toHaveCount(0);
    await payerField(page).blur();
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Choose which client in your book this is.');
    expect(writes(fake)).toHaveLength(0);
    await page.locator('[data-test="manual-payer-use-2"]').click();
    await expect(line(page)).toHaveText(`In your client book: ${SECOND}.`);
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(bodyOf(writes(fake)[0])).toMatchObject({ client_id: 2, sender_name: 'Mara Esempio' });
  });

  test('after a press, a letter typed and deleted brings the question back, and Save is refused again', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('Mara Esempio');
    await page.locator('[data-test="manual-payer-use-2"]').click();
    await expect(line(page)).toHaveText(`In your client book: ${SECOND}.`);
    await payerField(page).press('End');
    await payerField(page).pressSequentially('x');
    await payerField(page).press('Backspace');
    await expect(payerField(page)).toHaveValue('Mara Esempio');
    await expect(line(page)).toHaveText(QUESTION);
    await payerField(page).blur();
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Choose which client in your book this is.');
    expect(writes(fake)).toHaveLength(0);
  });

  test('"mara esempio" asks the same; "Mara Esempi" is close to both, each by its label', async ({ page }) => {
    await open(page, newFake());
    await openNew(page);
    await payerField(page).fill('mara esempio');
    await expect(line(page)).toHaveText(QUESTION);
    await expect(choices(page)).toHaveText([`Use ${FIRST}`, `Use ${SECOND}`]);
    await payerField(page).fill('Mara Esempi');
    await expect(line(page)).toHaveText('Close to a client in your book:');
    await expect(choices(page)).toHaveText([`Use ${FIRST}`, `Use ${SECOND}`, 'Add “Mara Esempi” as a new client']);
  });

  test('"O\'Neil" with "O\'Neil" and "O’Neil" in the book asks, with a fact on each button', async ({ page }) => {
    await open(page, newFake({ clients: [client(4, "O'Neil", { email: 'a@post.example' }), client(5, 'O’Neil')] }));
    await openNew(page);
    await payerField(page).fill("O'Neil");
    await expect(line(page)).toHaveText(QUESTION);
    await expect(choices(page)).toHaveText(["Use O'Neil (a@post.example)", 'Use O’Neil (no email)']);
  });

  test('four namesakes: the question has three buttons, and the list has four entries', async ({ page }) => {
    const four = [1, 2, 3, 4].map((i) => client(i, 'Mara Esempio', { email: `mara.${i}@post.example` }));
    await open(page, newFake({ clients: four }));
    await openNew(page);
    await payerField(page).fill('Mara Esempio');
    await expect(choices(page)).toHaveText([1, 2, 3].map((i) => `Use Mara Esempio (mara.${i}@post.example)`));
    await expect(options(page)).toHaveText([1, 2, 3, 4].map((i) => `Mara Esempio (mara.${i}@post.example)`));
  });
});

test.describe('#12393-B2 Edit payment', () => {
  test('linked to the second: the line names it, and an amount saved sends no client_id', async ({ page }) => {
    const fake = newFake({ payments: [pay({ id: 40, transaction_id: 'M-second', sender_name: 'Mara Esempio', client_id: 2 })] });
    await open(page, fake);
    await openEdit(page, 'M-second');
    await expect(line(page)).toHaveText(`In your client book: ${SECOND}.`);
    await page.locator('[data-test="manual-amount"]').fill('320');
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(bodyOf(writes(fake)[0])).toEqual({ gross_cents: 32000 });
  });

  test('a letter typed and deleted names the second again; a pick of the first asks on Cancel and Save moves the payment', async ({ page }) => {
    const fake = newFake({ payments: [pay({ id: 40, transaction_id: 'M-second', sender_name: 'Mara Esempio', client_id: 2 })] });
    await open(page, fake);
    await openEdit(page, 'M-second');
    await payerField(page).press('End');
    await payerField(page).pressSequentially('x');
    await expect(line(page)).not.toHaveText(`In your client book: ${SECOND}.`);
    await payerField(page).press('Backspace');
    await expect(line(page)).toHaveText(`In your client book: ${SECOND}.`);
    // The list opens on the field: its entries are labels, never the text.
    await payerField(page).click();
    await options(page).filter({ hasText: FIRST }).click();
    await expect(payerField(page)).toHaveValue('Mara Esempio');
    await expect(line(page)).toHaveText(`In your client book: ${FIRST}.`);
    // A changed hold is unsent input (M18).
    await page.locator('[data-test="manual-cancel"]').click();
    await expect(page.locator('[data-test="unsent-ask"]')).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(bodyOf(writes(fake)[0])).toEqual({ client_id: 1 });
  });

  test('no client and stored as "Mara Esempio": the question shows, and a note saves with no refusal and no client', async ({ page }) => {
    const fake = newFake({ payments: [pay({ id: 40, transaction_id: 'M-none', sender_name: 'Mara Esempio', client_id: null })] });
    await open(page, fake);
    await openEdit(page, 'M-none');
    await expect(line(page)).toHaveText(QUESTION);
    await page.locator('[data-test="manual-note"]').fill('Porträt, Abzug');
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(bodyOf(writes(fake)[0])).toEqual({ note: 'Porträt, Abzug' });
  });
});

test.describe('#12393-B2 the book read again', () => {
  test('client_exists with two namesakes in the fresh book: the book is read again, and the question, not one button', async ({ page }) => {
    // The page's book was read before the two were added elsewhere.
    const fake = newFake({ clients: [client(3, 'Luca Beispiel')] });
    await open(page, fake);
    await openNew(page);
    fake.clients = BOOK();
    const reads = clientReads(fake);
    await payerField(page).fill('Mara Esempio');
    await expect(line(page)).toHaveText('Not in your client book yet: Save adds it.');
    await page.locator('[data-test="manual-new-client-address"]').fill('Hofweg 4');
    await payerField(page).blur();
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Choose which client in your book this is.');
    expect(clientReads(fake)).toBe(reads + 1);
    await expect(line(page)).toHaveText(QUESTION);
    await expect(choices(page)).toHaveText([`Use ${FIRST}`, `Use ${SECOND}`]);
    // What ze typed for a new client stays, unsent, and names no one client
    // while the question is open (N17).
    await expect(page.locator('[data-test="manual-new-client-not-saved"]')).toHaveText('Not saved: that name is already in your client book. Add these on Clients.');
    expect(writes(fake)).toHaveLength(1);
  });

  test('guard: a fresh book whose steps take no client offers the carried client, with its one button', async ({ page }) => {
    const fake = newFake({ clients: [client(3, 'Luca Beispiel')], hidden: [client(7, 'Mara Esempio')] });
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('Mara Esempio');
    await payerField(page).blur();
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Mara Esempio is already in your client book.');
    await expect(choices(page)).toHaveText(['Use Mara Esempio']);
    await page.locator('[data-test="manual-payer-use-7"]').click();
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(2);
    expect(bodyOf(writes(fake)[1])).toMatchObject({ client_id: 7, sender_name: 'Mara Esempio' });
  });

  test('a held client deleted on the server: Save is refused, the book is read again, and the line is drawn from the text', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('Mara');
    await options(page).filter({ hasText: SECOND }).click();
    await expect(line(page)).toHaveText(`In your client book: ${SECOND}.`);
    fake.clients = fake.clients.filter((c) => c.id !== 2);
    const reads = clientReads(fake);
    await saveButton(page).click();
    await expect(page.locator('[data-test="manual-error"]')).toBeVisible();
    await expect.poll(() => clientReads(fake)).toBe(reads + 1);
    // One Mara Esempio is left, and the text fits it alone.
    await expect(line(page)).toHaveText('In your client book.');
    expect(bodyOf(writes(fake)[0])).toMatchObject({ client_id: 2 });
  });
});
