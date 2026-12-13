import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** "Add payers" with namesakes (system_3 #12393-B3, ruling 6, with rulings 4,
 *  5 and 8): two clients called Mara Esempio, two different people. A row
 *  holds the client the candidates read names and never looks it up again by
 *  its name; a name that fits both asks in the row; the notes and the list
 *  write each namesake by its label; candidates that arrive again leave a
 *  touched row alone. No request body carries a label. Every call is
 *  answered by an in-memory fake, behind a catch-all /api/ → 404 registered
 *  FIRST. Every name and email is invented. */

type Json = Record<string, any>;

const client = (id: number, name: string, over: Json = {}): Json => ({
  id, name, address: '', email: '', paypal_email: '', iban: '', notes: '', phone: '', instagram_url: '', telegram_url: '',
  created_at: '2026-03-12T10:00:00Z', updated_at: '2026-03-12T10:00:00Z', ...over,
});

// The spec's acceptance book: one at "Hauptstraße 5\n10115 Berlin", one with
// no address and a PayPal email, so both are written by row a.
const MARA_1 = () => client(1, 'Mara Esempio', { address: 'Hauptstraße 5\n10115 Berlin' });
const MARA_2 = () => client(2, 'Mara Esempio', { paypal_email: 'mara.zwei@example.test', created_at: '2026-11-24T10:00:00Z' });
const LUCA = () => client(3, 'Luca Beispiel', { address: 'Weg 3' });
const BOOK = (): Json[] => [MARA_1(), MARA_2(), LUCA()];
const FIRST = 'Mara Esempio (Hauptstraße 5)';
const SECOND = 'Mara Esempio (no postal address)';

// The read's own copy of a client (aspirant-server payerClientRef).
const ref = (c: Json): Json => ({ id: c.id, name: c.name, paypal_email: c.paypal_email || '', has_iban: !!c.iban });

const payer = (over: Json = {}): Json => ({
  key: 'email:mara.zwei@example.test', payer: 'Mara Esempio', tidied_name: 'Mara Esempio', paypal_email: 'mara.zwei@example.test',
  payment_ids: [21, 22], payment_count: 2, totals: [{ currency: 'EUR', cents: 24000 }],
  first_paid_on: '2026-08-12', last_paid_on: '2026-10-03', ...over,
});

// A bank row by name alone: it fits both namesakes, so the server names no
// client and marks it (#13857).
const byName = (over: Json = {}): Json =>
  payer({ key: 'name:mara esempio', payer: 'MARA ESEMPIO', paypal_email: '', payment_ids: [31], payment_count: 1, totals: [{ currency: 'EUR', cents: 12000 }], first_paid_on: '2026-09-01', last_paid_on: '2026-09-01', matches_several: true, ...over });

interface Fake {
  clients: Json[];
  /** Clients the server holds that the page's book has not read yet: a row's
   *  new name the same as one of these is refused with client_exists. */
  hidden: Json[];
  /** What the next read of the book returns, once; null = `clients`. */
  reread: Json[] | null;
  payers: Json[];
  requests: { method: string; path: string; body: string }[];
}

const newFake = (over: Partial<Fake> = {}): Fake => ({ clients: BOOK(), hidden: [], reread: null, payers: [], requests: [], ...over });

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// The server's "the same" for a new client's name, enough of it for these names.
const sameName = (s: string): string =>
  String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’]/g, '').replace(/[.,-]/g, ' ').split(/\s+/).filter(Boolean).join(' ');

let current: Fake | null = null;

async function open(page: Page, fake: Fake, width = 1440): Promise<void> {
  current = fake;
  await page.setViewportSize({ width, height: 900 });
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() || '';
    fake.requests.push({ method, path, body });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients' && method === 'GET') {
      const clients = fake.reread || fake.clients;
      if (fake.reread) {
        fake.clients = fake.reread;
        fake.reread = null;
      }
      return json(route, 200, { clients });
    }
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payers/candidates' && method === 'GET') return json(route, 200, { payers: fake.payers, left_out: {} });
    if (path === '/invoicing/payers' && method === 'POST') {
      const rows: Json[] = JSON.parse(body).payers;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r.client_id && ![...fake.clients, ...fake.hidden].some((c) => c.id === r.client_id)) {
          return json(route, 400, { error: { code: 'invalid_field', message: `payers[${i}].client_id does not name a client` } });
        }
        const exists = r.new_client_name && [...fake.clients, ...fake.hidden].find((c) => sameName(c.name) === sameName(r.new_client_name));
        if (exists) return json(route, 409, { error: { code: 'client_exists', message: `payers[${i}]: ${exists.name} is already in your client book` }, client: { id: exists.id, name: exists.name }, row: i });
      }
      return json(route, 200, { clients_added: 0, payments_linked: rows.reduce((n, r) => n + r.payment_ids.length, 0), clients: [] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Clients', exact: true }).click();
}

async function openPayers(page: Page): Promise<void> {
  await page.locator('[data-test="clients-add-from-payments"]').click();
  await expect(page.locator('[data-test="payers-dialog"]')).toBeVisible();
}

const rows = (page: Page) => page.locator('[data-test="payers-row"]');
const check = (page: Page, i: number) => rows(page).nth(i).locator('input[type="checkbox"]');
const nameField = (page: Page, i: number) => rows(page).nth(i).getByRole('combobox').first();
const optionsOf = (page: Page, i: number) => rows(page).nth(i).getByRole('listbox', { name: 'Suggestions' }).getByRole('option');
const lineOf = (page: Page, i: number) => rows(page).nth(i).locator('[data-test="payers-row-book-line"]');
const choicesOf = (page: Page, i: number) => rows(page).nth(i).locator('[data-test="payers-row-book-choices"] button');
const wayOutOf = (page: Page, i: number) => rows(page).nth(i).locator('[data-test="payers-row-book-way-out"]');
const save = (page: Page) => page.locator('[data-test="payers-save"]');
const hint = (page: Page) => page.locator('[data-test="payers-save-hint"]');
const ask = (page: Page) => page.locator('[data-test="unsent-ask"]');
const saves = (fake: Fake) => fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/payers');
const posted = (fake: Fake, n = 0) => JSON.parse(saves(fake)[n].body).payers;
const QUESTION = 'This name fits more than one client in your book:';
const WAY_OUT = 'If this is someone else, add them on Clients first.';

// Nothing stores the label: across every test here, no request body holds a
// round bracket (#12393 acceptance).
test.afterEach(() => {
  const bodies = (current?.requests || []).map((r) => r.body).filter(Boolean);
  for (const b of bodies) expect(b, b).not.toContain('(');
  current = null;
});

test.describe('#12393-B3 "Add payers" with namesakes', () => {
  test('a PayPal row the server matched to the second holds the second: its line names it, no PayPal note, Save sends its id', async ({ page }) => {
    const fake = newFake({ payers: [payer({ same_client: ref(MARA_2()) })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await expect(lineOf(page, 0)).toHaveText(`In your client book: ${SECOND}.`);
    await expect(choicesOf(page, 0)).toHaveCount(0);
    // The second already has that PayPal email.
    await expect(rows(page).nth(0).locator('[data-test="payers-row-paypal"]')).toHaveCount(0);
    await expect(save(page)).toBeEnabled();
    await save(page).click();
    await expect(page.locator('[data-test="payers-dialog"]')).toBeHidden();
    expect(posted(fake)).toEqual([{ payment_ids: [21, 22], client_id: 2 }]);
  });

  test('a row by a name that fits both asks in the row, with the way out; the footer says so and Save waits for a press', async ({ page }) => {
    const fake = newFake({ payers: [byName()] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await expect(nameField(page, 0)).toHaveValue('Mara Esempio');
    await expect(lineOf(page, 0)).toHaveText(QUESTION);
    await expect(choicesOf(page, 0)).toHaveText([`Use ${FIRST}`, `Use ${SECOND}`]);
    await expect(wayOutOf(page, 0)).toHaveText(WAY_OUT);
    await expect(rows(page).nth(0).getByRole('button', { name: /^Add/ })).toHaveCount(0);
    await expect(hint(page)).toHaveText('Choose a client for Mara Esempio');
    await expect(save(page)).toBeDisabled();
    await rows(page).nth(0).locator('[data-test="payers-row-book-use-2"]').click();
    await expect(lineOf(page, 0)).toHaveText(`In your client book: ${SECOND}.`);
    await expect(hint(page)).toHaveCount(0);
    await save(page).click();
    await expect(page.locator('[data-test="payers-dialog"]')).toBeHidden();
    expect(posted(fake)).toEqual([{ payment_ids: [31], client_id: 2 }]);
  });

  test('the row\'s list writes each namesake by its label and a pick holds it; guard: "haupt" lists neither', async ({ page }) => {
    const fake = newFake({ payers: [byName()] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await nameField(page, 0).fill('Mara');
    await expect(optionsOf(page, 0)).toHaveText([FIRST, SECOND]);
    await optionsOf(page, 0).filter({ hasText: SECOND }).click();
    await expect(nameField(page, 0)).toHaveValue('Mara Esempio');
    await expect(lineOf(page, 0)).toHaveText(`In your client book: ${SECOND}.`);
    // The list narrows by the name only (ruling 3).
    await nameField(page, 0).fill('haupt');
    await expect(optionsOf(page, 0)).toHaveCount(0);
  });

  test('the PayPal note names the client it saves on by its label', async ({ page }) => {
    const fake = newFake({ payers: [payer({ key: 'email:mara.eins@example.test', paypal_email: 'mara.eins@example.test', same_client: ref(MARA_1()) })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await expect(lineOf(page, 0)).toHaveText(`In your client book: ${FIRST}.`);
    await expect(rows(page).nth(0).locator('[data-test="payers-row-paypal"]')).toHaveText(`Their PayPal email will be saved on ${FIRST}.`);
  });

  test('a row whose read names a client the page\'s book does not hold yet keeps it: nothing is asked, and Save sends its id', async ({ page }) => {
    const nora = client(7, 'Nora Fremd');
    const fake = newFake({ hidden: [nora], payers: [payer({ key: 'email:nora@example.test', payer: 'Nora Fremd', tidied_name: 'Nora Fremd', paypal_email: 'nora@example.test', same_client: ref(nora) })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await expect(lineOf(page, 0)).toHaveText('In your client book.');
    await expect(choicesOf(page, 0)).toHaveCount(0);
    await save(page).click();
    await expect(page.locator('[data-test="payers-dialog"]')).toBeHidden();
    expect(posted(fake)).toEqual([{ payment_ids: [21, 22], client_id: 7 }]);
  });

  test('candidates arriving again: a row left alone takes the new read and asks; a row ze picked on keeps its client', async ({ page }) => {
    // The first read names client 1 for three rows by name; the second names
    // none and marks them.
    const named = (key: string, payerName: string, ids: number[]) => byName({ key, payer: payerName, payment_ids: ids, matches_several: false, same_client: ref(MARA_1()) });
    const first = [named('name:a', 'MARA ESEMPIO', [31]), named('name:b', 'mara esempio', [32]), named('name:c', 'Mara  Esempio', [33])];
    const fake = newFake({ payers: first });
    await open(page, fake);
    // Saving a client starts the page's read of the book; it is held until
    // the dialog is open and filled in, then lands, and the page reads the
    // candidates again (ClientsPanel, #13701), as #11671's spec does.
    await page.route(/\/api\/invoicing\/clients\/\d+$/, (route) =>
      route.request().method() === 'PUT' ? json(route, 200, { client: fake.clients[2] }) : route.fallback());
    let releaseClients: (() => void) | null = null;
    let holdClients = false;
    await page.route(/\/api\/invoicing\/clients$/, async (route) => {
      if (route.request().method() !== 'GET' || !holdClients) return route.fallback();
      holdClients = false;
      await new Promise<void>((r) => (releaseClients = r));
      return json(route, 200, { clients: fake.clients });
    });
    const edit = page.locator('[data-test="client-edit-3"]:visible');
    if (await edit.count()) await edit.click();
    else await page.locator('[data-test="client-row"]').nth(2).click();
    holdClients = true;
    await page.locator('[data-test="client-save"]').click();
    await expect.poll(() => releaseClients !== null).toBe(true);
    await expect(page.getByRole('dialog', { name: /client/i })).toHaveCount(0);

    await openPayers(page);
    // Row a: ticked, left alone. Row b: not ticked. Row c: ticked, and the
    // second picked from its list.
    await check(page, 0).check();
    await expect(lineOf(page, 0)).toHaveText(`In your client book: ${FIRST}.`);
    await check(page, 2).check();
    await nameField(page, 2).fill('Mara');
    await optionsOf(page, 2).filter({ hasText: SECOND }).click();
    await expect(lineOf(page, 2)).toHaveText(`In your client book: ${SECOND}.`);

    fake.payers = first.map((p) => ({ ...p, same_client: undefined, matches_several: true }));
    const before = fake.requests.filter((r) => r.path === '/invoicing/payers/candidates').length;
    releaseClients!();
    await expect.poll(() => fake.requests.filter((r) => r.path === '/invoicing/payers/candidates').length).toBeGreaterThan(before);

    await expect(check(page, 0)).toBeChecked();
    await expect(lineOf(page, 0)).toHaveText(QUESTION);
    await expect(choicesOf(page, 0)).toHaveText([`Use ${FIRST}`, `Use ${SECOND}`]);
    await check(page, 1).check();
    await expect(lineOf(page, 1)).toHaveText(QUESTION);
    await expect(lineOf(page, 2)).toHaveText(`In your client book: ${SECOND}.`);
    await expect(hint(page)).toHaveText('Choose a client for Mara Esempio');
  });

  test('client_exists with two namesakes in the book read again: the row asks which, not one "Use"', async ({ page }) => {
    // The page's book has not read the two yet; the server holds them.
    const fake = newFake({ clients: [LUCA()], hidden: [MARA_1(), MARA_2()], payers: [byName({ matches_several: false })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await expect(lineOf(page, 0)).toHaveText('Not in your client book yet: it will be added.');
    fake.reread = [LUCA(), MARA_1(), MARA_2()];
    const reads = fake.requests.filter((r) => r.method === 'GET' && r.path === '/invoicing/clients').length;
    await save(page).click();
    await expect(lineOf(page, 0)).toHaveText(QUESTION);
    expect(fake.requests.filter((r) => r.method === 'GET' && r.path === '/invoicing/clients').length).toBeGreaterThan(reads);
    await expect(choicesOf(page, 0)).toHaveText([`Use ${FIRST}`, `Use ${SECOND}`]);
    await expect(rows(page).nth(0).locator('[data-test="payers-row-error"]')).toHaveCount(0);
    await expect(hint(page)).toHaveText('Choose a client for Mara Esempio');
    await rows(page).nth(0).locator('[data-test="payers-row-book-use-1"]').click();
    await save(page).click();
    await expect(page.locator('[data-test="payers-dialog"]')).toBeHidden();
    expect(posted(fake, 1)).toEqual([{ payment_ids: [31], client_id: 1 }]);
  });

  test('guard: client_exists when the book read again still holds no client the steps take offers the carried client, alone', async ({ page }) => {
    const fake = newFake({ clients: [LUCA()], hidden: [MARA_1()], payers: [byName({ matches_several: false })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await save(page).click();
    await expect(rows(page).nth(0).locator('[data-test="payers-row-error"]')).toHaveText('Mara Esempio is already in your client book.');
    await expect(choicesOf(page, 0)).toHaveText(['Use Mara Esempio']);
  });

  test('a changed hold is unsent: with the tick undone and the name as read, Cancel still asks first', async ({ page }) => {
    const fake = newFake({ payers: [payer({ same_client: ref(MARA_2()) })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await nameField(page, 0).fill('Mara');
    await optionsOf(page, 0).filter({ hasText: FIRST }).click();
    await expect(nameField(page, 0)).toHaveValue('Mara Esempio');
    await expect(lineOf(page, 0)).toHaveText(`In your client book: ${FIRST}.`);
    // Only the held client now differs from the read: the tick is undone
    // and the name is the one the read gave.
    await check(page, 0).uncheck();
    await page.locator('[data-test="payers-cancel"]').click();
    await expect(ask(page)).toBeVisible();
  });

  test('two rows of a name that fits both namesakes each ask; neither joins the other as one new client', async ({ page }) => {
    // Two PayPal emails of one name the server matched to no client (#13857).
    const fake = newFake({ payers: [byName({ key: 'email:a@example.test', payer: 'Mara Esempio', paypal_email: 'a@example.test', payment_ids: [41] }), byName({ key: 'email:b@example.test', payer: 'Mara Esempio', paypal_email: 'b@example.test', payment_ids: [42] })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await check(page, 1).check();
    await expect(lineOf(page, 0)).toHaveText(QUESTION);
    await expect(lineOf(page, 1)).toHaveText(QUESTION);
    await expect(rows(page).nth(1).locator('[data-test="payers-row-book-add-second"]')).toHaveCount(0);
    await expect(save(page)).toBeDisabled();
    await rows(page).nth(0).locator('[data-test="payers-row-book-use-1"]').click();
    await rows(page).nth(1).locator('[data-test="payers-row-book-use-2"]').click();
    await expect(save(page)).toHaveText('Add to client book (2)');
    await save(page).click();
    await expect(page.locator('[data-test="payers-dialog"]')).toBeHidden();
    expect(posted(fake)).toEqual([{ payment_ids: [41], client_id: 1 }, { payment_ids: [42], client_id: 2 }]);
  });

  test('a held client gone on the server: Save is refused, the book is read again, and the row\'s line is drawn from its text', async ({ page }) => {
    const fake = newFake({ payers: [payer({ same_client: ref(MARA_2()) })] });
    await open(page, fake);
    await openPayers(page);
    await check(page, 0).check();
    await expect(lineOf(page, 0)).toHaveText(`In your client book: ${SECOND}.`);
    // Client 2 is deleted elsewhere; the page's book still holds it. The
    // server's candidates read then names client 1 by the name.
    fake.clients = [MARA_1(), LUCA()];
    fake.payers = [payer({ same_client: ref(MARA_1()) })];
    const reads = fake.requests.filter((r) => r.method === 'GET' && r.path === '/invoicing/clients').length;
    await save(page).click();
    await expect(page.locator('[data-test="payers-error"]')).toContainText('Nothing was saved.');
    expect(fake.requests.filter((r) => r.method === 'GET' && r.path === '/invoicing/clients').length).toBeGreaterThan(reads);
    // One Mara Esempio is left, so no label; the line is the text's.
    await expect(lineOf(page, 0)).toHaveText('In your client book.');
    await expect(page.locator('[data-test="payers-error"]')).toContainText('Nothing was saved.');
    await save(page).click();
    await expect(page.locator('[data-test="payers-dialog"]')).toBeHidden();
    expect(posted(fake, 1)).toEqual([{ payment_ids: [21, 22], client_id: 1 }]);
  });
});
