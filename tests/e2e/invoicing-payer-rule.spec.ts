import { test, expect, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';
import { fitsClient, lookAlikePairs, matchPayer, nameContains, namesAreClose, namesAreSame } from '../../src/components/invoicing/payerMatch.js';

/** One rule for a payer's name on both sides (system_3 #12360, amending
 *  §3.142 Decisions 2-5 and §3.160 Decision 1). A name is read in a words
 *  form and a letters form; "the same", "close" and "contains" are defined on
 *  them; a name that fits clients spelled in more than one way is asked
 *  about; a Save refused because the client exists offers that client. Every
 *  call is answered by an in-memory fake, behind a catch-all /api/ → 404.
 *  Every name is invented. */

type Json = Record<string, any>;

// Ruling 10: one table, two copies. This file is the client's; aspirant-server
// holds a copy at server/handlers/testdata/payer_match_pairs.json. Change both
// together.
const PAIRS: Array<{ a: string; b: string; state: 'same' | 'close' | 'different' }> = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'payer_match_pairs.json'), 'utf8'),
);

const stateOf = (a: string, b: string) => (namesAreSame(a, b) ? 'same' : namesAreClose(a, b) ? 'close' : 'different');
const book = (...names: string[]) => names.map((name, i) => ({ id: i + 1, name }));

test.describe('#12360 the rule', () => {
  test('every pair of the shared table has its ruled state, both ways round', () => {
    expect(PAIRS).toHaveLength(67);
    for (const p of PAIRS) {
      expect(stateOf(p.a, p.b), `${p.a} | ${p.b}`).toBe(p.state);
      expect(stateOf(p.b, p.a), `${p.b} | ${p.a}`).toBe(p.state);
    }
  });

  test('closest first: (e), then the word cases, then (c)', () => {
    const r = matchPayer('Mara Esempio', book('Mara Esempia', 'Esempio Mara', 'MaraEsempio'));
    expect(r.state).toBe('close');
    expect(r.candidates.map((c: Json) => c.name)).toEqual(['MaraEsempio', 'Esempio Mara', 'Mara Esempia']);
  });

  test('step 2: the clients that are the same are asked about, one per client, in the book\'s order', () => {
    const r = matchPayer('anna lena schmidt', book('Anna-Lena Schmidt', 'Anna Lena Schmidt'));
    expect(r.state).toBe('several');
    expect(r.candidates.map((c: Json) => c.id)).toEqual([1, 2]);
    // Step 1: the one whose name reads like the text wins, white space aside.
    expect(matchPayer('Anna Lena  Schmidt', book('Anna-Lena Schmidt', 'Anna Lena Schmidt'))).toMatchObject({ state: 'same', client: { id: 2 } });
    // #12393 ruling 4: two clients spelled alike are two candidates, not one
    // spelling, and step 3's "first in the book's order" is gone.
    expect(matchPayer('mara esempio', book('Mara Esempio', 'Mara Esempio')).candidates.map((c: Json) => c.id)).toEqual([1, 2]);
  });

  test('#12393 step 1 reads alike: "O\'Neil" and "O’Neil" both fit, so either one typed asks', () => {
    const b = book("O'Neil", 'O’Neil');
    expect(matchPayer("O'Neil", b).candidates.map((c: Json) => c.id)).toEqual([1, 2]);
    expect(matchPayer('O’Neil', b).state).toBe('several');
  });

  test('#12393 step 2 takes each same client\'s namesakes: three buttons\' worth for "MARA ESEMPIO"', () => {
    const r = matchPayer('MARA ESEMPIO', book('Mara Esempio', 'mara esempio', 'Mara Esempio'));
    expect(r.state).toBe('several');
    expect(r.candidates.map((c: Json) => c.id)).toEqual([1, 2, 3]);
  });

  test('#12393 M3: a name made only of marks is taken by step 1 and by no other step', () => {
    expect(matchPayer('...', book('...', 'Galerie Nord'))).toMatchObject({ state: 'same', client: { id: 1 } });
    expect(matchPayer('..', book('...'))).toEqual({ state: 'new' });
  });

  test('#12393 step 0: a held client is the match while step 1 or step 2 would take it, each asked on its own', () => {
    const b = book('Anna-Lena Schmidt', 'Anna Lena Schmidt');
    // T1: step 1 takes client 2, and step 2 takes client 1, so client 1 held
    // stays held, and the text fits more than it.
    expect(matchPayer('Anna Lena Schmidt', b, b[0])).toEqual({ state: 'same', client: b[0], held: true, fitsSeveral: true });
    expect(fitsClient('Anna Lena Schmidt', b[0], b)).toBe(true);
    // A text the held client does not fit: the steps decide.
    const m = book('Mara Esempio', 'Galerie Nord');
    expect(fitsClient('Galerie Nord', m[0], m)).toBe(false);
    expect(matchPayer('Galerie Nord', m, m[0])).toEqual({ state: 'same', client: m[1] });
    // Held alone in its name: it fits one client only.
    expect(matchPayer('Mara Esempio', m, m[0])).toMatchObject({ held: true, fitsSeveral: false });
  });

  test('the tidied name is matched after the typed one, before "close"', () => {
    expect(matchPayer('ışık yıldız', book('Işık Yıldız'))).toMatchObject({ state: 'same', client: { id: 1 } });
  });

  test('a name with a combining accent, against two clients spelled with and without it, is the first', () => {
    expect(matchPayer('Renée Fittizio', book('Renée Fittizio', 'Renee Fittizio'))).toMatchObject({ state: 'same', client: { id: 1 } });
  });

  test('"contains" on the letters form; a field with no letters lists everything', () => {
    expect(nameContains('Anna-Lena Schmidt', 'anna l')).toBe(true);
    expect(nameContains("O'Brien", 'o br')).toBe(true);
    expect(nameContains('Mara Esempio', '...')).toBe(true);
    expect(nameContains('Mara Esempio', 'anna')).toBe(false);
  });

  test('the Clients look-alike pairs gain the pairs that become close', () => {
    const pairs = lookAlikePairs(book("O'Neil", 'O Neil', 'Galerie Nord'));
    expect(pairs.map(([a, b]: Json[]) => [a.name, b.name])).toEqual([["O'Neil", 'O Neil']]);
  });
});

// ---- The payment dialog -------------------------------------------------

interface Fake {
  clients: Json[];
  /** Clients the server holds that the dialog's read of the book did not
   *  see: a new client name the same as one of these is refused with 409
   *  client_exists, carrying it (ruling 8). */
  hidden: Json[];
  payments: Json[];
  requests: Array<{ method: string; path: string; body: Json }>;
}

const newFake = (over: Partial<Fake> = {}): Fake => ({ clients: [], hidden: [], payments: [], requests: [], ...over });

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const pay = (over: Json): Json => ({
  id: 40, kind: 'incoming', entry: 'manual', source: 'manual', transaction_id: 'M-hand', method: 'bank_transfer', reference: '',
  paid_on: '2026-10-20T00:00:00Z', currency: 'EUR', gross_cents: 35000, fee_cents: 0, net_cents: 0, sender_name: 'Galerie Nord',
  sender_email: '', note: '', category: 'paid_work', client_id: null, on_invoice: false, on_issued_invoice: false, invoice: null,
  removed_at: null, created_at: '2026-10-21T09:00:00Z', ...over,
});

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData() || '{}') : {};
    fake.requests.push({ method, path, body });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/invoices') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/paypal-rows') return json(route, 200, { rows: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    const exists = body.new_client_name && fake.hidden.find((c) => namesAreSame(c.name, body.new_client_name));
    if (exists) return json(route, 409, { error: { code: 'client_exists', message: `${exists.name} is already in your client book` }, client: exists });
    if (path === '/invoicing/payments/manual' && method === 'POST') {
      const payment = pay({ ...body, id: 41 });
      const out: Json = { payment };
      if (body.new_client_name) out.client = { id: 90, name: body.new_client_name };
      return json(route, 201, out);
    }
    const m = path.match(/^\/invoicing\/payments\/(\d+)$/);
    if (m && method === 'PATCH') {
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
  await page.locator('[data-test="manual-date"]').fill('2026-10-20');
  await page.locator('[data-test="manual-amount"]').fill('90');
}

async function openEdit(page: Page, txn: string) {
  const row = page.locator(`[data-test="payment-row"][data-txn="${txn}"]`);
  const narrow = await page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);
  if (narrow) await row.locator('[data-test="row-who"]').click();
  else await row.locator('[data-test="payment-edit"]').click();
  await expect(page.getByRole('dialog', { name: 'Edit payment', exact: true })).toBeVisible();
}

const payerField = (page: Page) => page.locator('[data-test="manual-payer"]');
const line = (page: Page) => page.locator('[data-test="manual-payer-line"]');
const payerError = (page: Page) => page.locator('[data-test="manual-payer-error"]');
const saveButton = (page: Page) => page.locator('[data-test="manual-save"]');
const writes = (fake: Fake) => fake.requests.filter((r) => r.method === 'POST' || r.method === 'PATCH');

test.describe('#12360 "Paid by"', () => {
  test('"A B Co" with "A-B Co" in the book is that client, and Save sends its id', async ({ page }) => {
    const fake = newFake({ clients: [{ id: 3, name: 'A-B Co' }] });
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('A B Co');
    await expect(line(page)).toHaveText('In your client book.');
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(writes(fake)[0].body).toMatchObject({ sender_name: 'A B Co', client_id: 3 });
    expect(writes(fake)[0].body.new_client_name).toBeUndefined();
  });

  test('"O Neil" is close to "O\'Neil"; "O´Neil" is the same', async ({ page }) => {
    await open(page, newFake({ clients: [{ id: 4, name: "O'Neil" }] }));
    await openNew(page);
    await payerField(page).fill('O Neil');
    await expect(line(page)).toHaveText('Close to a client in your book:');
    await expect(page.locator('[data-test="manual-payer-use-4"]')).toHaveText("Use O'Neil");
    await payerField(page).fill('O´Neil');
    await expect(line(page)).toHaveText('In your client book.');
  });

  test('closest first, in the dialog', async ({ page }) => {
    await open(page, newFake({ clients: book('Mara Esempia', 'Esempio Mara', 'MaraEsempio') }));
    await openNew(page);
    await payerField(page).fill('Mara Esempio');
    await expect(page.locator('[data-test="manual-payer-choices"] button')).toHaveText(['Use MaraEsempio', 'Use Esempio Mara', 'Use Mara Esempia', 'Add “Mara Esempio” as a new client']);
  });

  test('a name that fits two spellings is asked about; Save is refused until one is chosen', async ({ page }) => {
    const fake = newFake({ clients: book('Anna-Lena Schmidt', 'Anna Lena Schmidt') });
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('anna lena schmidt');
    await expect(line(page)).toHaveText('This name fits more than one client in your book:');
    await expect(page.locator('[data-test="manual-payer-choices"] button')).toHaveText(['Use Anna-Lena Schmidt', 'Use Anna Lena Schmidt']);
    await expect(page.locator('[data-test="manual-payer-add-new"]')).toHaveCount(0);
    // Leave the field: at 390 its open suggestion list covers Save.
    await payerField(page).blur();
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Choose which client in your book this is.');
    expect(writes(fake)).toHaveLength(0);
    await page.locator('[data-test="manual-payer-use-2"]').click();
    // #12393 ruling 5: the press holds that client, and the text fits both,
    // so the line names the one held.
    await expect(line(page)).toHaveText('In your client book: Anna Lena Schmidt.');
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(writes(fake)[0].body).toMatchObject({ sender_name: 'Anna Lena Schmidt', client_id: 2 });
  });

  test('guard: a name spelled letter for letter as one of them is never asked about', async ({ page }) => {
    await open(page, newFake({ clients: book('Anna-Lena Schmidt', 'Anna Lena Schmidt') }));
    await openNew(page);
    await payerField(page).fill('Anna Lena Schmidt');
    await expect(line(page)).toHaveText('In your client book.');
  });

  // #12393 ruling 4 changes this line of #12360's acceptance: it was "gives
  // the first in the book's order and no question".
  test('two clients spelled alike, typed in another case, are asked about', async ({ page }) => {
    const fake = newFake({ clients: book('Mara Esempio', 'Mara Esempio') });
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('mara esempio');
    await expect(line(page)).toHaveText('This name fits more than one client in your book:');
    await payerField(page).blur();
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Choose which client in your book this is.');
    expect(writes(fake)).toHaveLength(0);
  });

  test('Edit: a stored name that fits two clients shows the question, and an amount is saved with no refusal', async ({ page }) => {
    const fake = newFake({ clients: book('Anna-Lena Schmidt', 'Anna Lena Schmidt'), payments: [pay({ id: 40, transaction_id: 'M-anna', sender_name: 'anna lena schmidt' })] });
    await open(page, fake);
    await openEdit(page, 'M-anna');
    await expect(line(page)).toHaveText('This name fits more than one client in your book:');
    await page.locator('[data-test="manual-amount"]').fill('400');
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(1);
    expect(writes(fake)[0].body).toEqual({ gross_cents: 40000 });
  });

  test('"ışık yıldız" with "Işık Yıldız" in the book is that client', async ({ page }) => {
    await open(page, newFake({ clients: book('Işık Yıldız') }));
    await openNew(page);
    await payerField(page).fill('ışık yıldız');
    await expect(line(page)).toHaveText('In your client book.');
  });

  test('"anna l" lists "Anna-Lena Schmidt"; "..." lists the whole book', async ({ page }) => {
    await open(page, newFake({ clients: book('Anna-Lena Schmidt', 'Galerie Nord') }));
    await openNew(page);
    const options = page.getByRole('dialog').getByRole('listbox', { name: 'Suggestions' }).getByRole('option');
    await payerField(page).fill('anna l');
    await expect(options).toHaveText(['Anna-Lena Schmidt']);
    await payerField(page).fill('...');
    await expect(options).toHaveText(['Anna-Lena Schmidt', 'Galerie Nord']);
  });
});

test.describe('#12360 ruling 8: a Save refused because the client exists', () => {
  test('offers that client; the address stays, unsent; "Use" sends the id; a new name sends the address', async ({ page }) => {
    const fake = newFake({ hidden: [{ id: 7, name: 'Li-Na Wu' }] });
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('Li Na Wu');
    await page.locator('[data-test="manual-new-client-address"]').fill('Hofweg 4');
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Li-Na Wu is already in your client book.');
    await expect(page.locator('[data-test="manual-payer-choices"] button')).toHaveText(['Use Li-Na Wu']);
    await expect(line(page)).toHaveCount(0);
    await expect(page.locator('[data-test="manual-new-client-address"]')).toHaveValue('Hofweg 4');
    await expect(page.locator('[data-test="manual-new-client-not-saved"]')).toHaveText('Not saved: Li-Na Wu is already in your client book. Add these on Clients.');

    // A Save without a press is refused, and sends nothing. The refusal put
    // focus in the field, so leave it: at 390 its list covers Save.
    await payerField(page).blur();
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Li-Na Wu is already in your client book.');
    expect(writes(fake)).toHaveLength(1);

    // "Use": the field reads the client's name, held as the match.
    await page.locator('[data-test="manual-payer-use-7"]').click();
    await expect(payerField(page)).toHaveValue('Li-Na Wu');
    await expect(line(page)).toHaveText('In your client book.');
    await expect(page.locator('[data-test="manual-new-client-not-saved"]')).toBeVisible();

    // Typing a new name takes the held client and the line away; that Save
    // sends the address with the new client.
    await payerField(page).fill('Galerie Süd');
    await expect(page.locator('[data-test="manual-new-client-not-saved"]')).toHaveCount(0);
    await expect(line(page)).toHaveText('Not in your client book yet: Save adds it.');
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(2);
    expect(writes(fake)[1].body).toMatchObject({ new_client_name: 'Galerie Süd', new_client_address: 'Hofweg 4' });
  });

  test('after "Use", Save sends the client\'s id and no address', async ({ page }) => {
    const fake = newFake({ hidden: [{ id: 7, name: 'Li-Na Wu' }] });
    await open(page, fake);
    await openNew(page);
    await payerField(page).fill('Li Na Wu');
    await page.locator('[data-test="manual-new-client-address"]').fill('Hofweg 4');
    await saveButton(page).click();
    await page.locator('[data-test="manual-payer-use-7"]').click();
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(2);
    expect(writes(fake)[1].body).toMatchObject({ sender_name: 'Li-Na Wu', client_id: 7 });
    expect(writes(fake)[1].body.new_client_address).toBeUndefined();
    expect(writes(fake)[1].body.new_client_name).toBeUndefined();
  });

  test('on an edit, "Use" that puts the stored name back sends the client\'s id', async ({ page }) => {
    const fake = newFake({ hidden: [{ id: 7, name: 'Li-Na Wu' }], payments: [pay({ id: 40, transaction_id: 'M-li', sender_name: 'Li-Na Wu' })] });
    await open(page, fake);
    await openEdit(page, 'M-li');
    await payerField(page).fill('Li Na Wu');
    await saveButton(page).click();
    await expect(payerError(page)).toHaveText('Li-Na Wu is already in your client book.');
    await page.locator('[data-test="manual-payer-use-7"]').click();
    await expect(line(page)).toHaveText('In your client book.');
    await saveButton(page).click();
    await expect.poll(() => writes(fake).length).toBe(2);
    expect(writes(fake)[1].body).toEqual({ client_id: 7 });
  });
});

// ---- Clients ------------------------------------------------------------

test('#12360 Clients: "O\'Neil" and "O Neil" are named in the look-alike line', async ({ page }) => {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '');
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'F', address: 'A', steuernummer: '1', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: "O'Neil", address: '', email: '', paypal_email: '', notes: '' }, { id: 2, name: 'O Neil', address: '', email: '', paypal_email: '', notes: '' }] });
    if (path === '/invoicing/payers/candidates') return json(route, 200, { payers: [], left_out: {} });
    if (['/invoicing/payments', '/invoicing/expenses', '/invoicing/invoices'].includes(path)) return json(route, 200, { payments: [], expenses: [], invoices: [] });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Clients' }).click();
  await expect(page.locator('[data-test="clients-review-sentence"]').first()).toHaveText("2 clients look like the same person: O'Neil and O Neil.");
});
