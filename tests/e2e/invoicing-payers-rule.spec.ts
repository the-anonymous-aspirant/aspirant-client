import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { namesAreSame } from '../../src/components/invoicing/payerMatch.js';

/** "Add payers" under one rule for a payer's name (system_3 #12360): a row
 *  whose name fits clients spelled in more than one way asks which (ruling 5,
 *  step 2); a new row whose letters are a ticked new row's above it asks
 *  about that row, after the book's own question (ruling 6); a Save refused
 *  because a row's client exists offers that client at the row (ruling 8).
 *  Every call is answered by an in-memory fake of aspirant-server; a
 *  catch-all /api/ → 404 is registered FIRST. Every name is invented. */

type Json = Record<string, any>;

interface Fake {
  clients: Json[];
  /** Clients the server holds that the dialog's read of the book did not
   *  see: a new client name the same as one is refused with 409
   *  client_exists, carrying the client and the row (ruling 8). */
  hidden: Json[];
  payers: Json[];
  requests: Array<{ method: string; path: string; body: string }>;
}

let nextId = 0;
const payer = (name: string, over: Json = {}): Json => {
  nextId += 1;
  return {
    key: `name:${nextId}`, payer: name, tidied_name: name, paypal_email: '', payment_ids: [100 + nextId], payment_count: 1,
    totals: [{ currency: 'EUR', cents: 12000 }], first_paid_on: '2026-09-01', last_paid_on: '2026-09-01', ...over,
  };
};

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() || '';
    fake.requests.push({ method, path, body });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payers/candidates' && method === 'GET') return json(route, 200, { payers: fake.payers, left_out: {} });
    if (path === '/invoicing/payers' && method === 'POST') {
      const rows: Json[] = JSON.parse(body).payers;
      for (const [i, r] of rows.entries()) {
        const exists = r.new_client_name && fake.hidden.find((c) => namesAreSame(c.name, r.new_client_name));
        if (exists) return json(route, 409, { error: { code: 'client_exists', message: `payers[${i}]: ${exists.name} is already in your client book` }, client: exists, row: i });
      }
      const linked = rows.reduce((n, r) => n + r.payment_ids.length, 0);
      return json(route, 200, { clients_added: rows.filter((r) => r.new_client_name).length, payments_linked: linked, clients: [] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Clients' }).click();
  await page.locator('[data-test="clients-add-from-payments"]').click();
  await expect(page.locator('[data-test="payers-dialog"]')).toBeVisible();
}

const rows = (page: Page) => page.locator('[data-test="payers-row"]');
const check = (page: Page, i: number) => rows(page).nth(i).locator('input[type="checkbox"]');
const lineOf = (page: Page, i: number) => rows(page).nth(i).locator('[data-test="payers-row-book-line"]');
const buttonsOf = (page: Page, i: number) => rows(page).nth(i).locator('[data-test="payers-row-book-choices"] button');
const save = (page: Page) => page.locator('[data-test="payers-save"]');
const hint = (page: Page) => page.locator('[data-test="payers-save-hint"]');
const posts = (fake: Fake) => fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/payers').map((r) => JSON.parse(r.body).payers);

test.describe('#12360 "Add payers"', () => {
  test('step 2: a row whose name fits two spellings asks which, and the footer names it', async ({ page }) => {
    const fake: Fake = { clients: [{ id: 1, name: 'Anna-Lena Schmidt' }, { id: 2, name: 'Anna Lena Schmidt' }], hidden: [], payers: [payer('Anna.Lena Schmidt')], requests: [] };
    await open(page, fake);
    await check(page, 0).check();
    await expect(lineOf(page, 0)).toHaveText('This name fits more than one client in your book:');
    await expect(buttonsOf(page, 0)).toHaveText(['Use Anna-Lena Schmidt', 'Use Anna Lena Schmidt']);
    await expect(hint(page)).toHaveText('Choose a client for Anna.Lena Schmidt');
    await expect(save(page)).toBeDisabled();
    await rows(page).nth(0).locator('[data-test="payers-row-book-use-1"]').click();
    // "Anna-Lena Schmidt" still fits both spellings, so the line names the
    // client "Use" held: the text alone cannot say which (system_3 #12393
    // ruling 5, M8, N16; B3 holds the client pressed).
    await expect(lineOf(page, 0)).toHaveText('In your client book: Anna-Lena Schmidt.');
    await expect(hint(page)).toHaveCount(0);
    await save(page).click();
    await expect.poll(() => posts(fake).length).toBe(1);
    expect(posts(fake)[0]).toEqual([{ payment_ids: fake.payers[0].payment_ids, client_id: 1 }]);
  });

  test('ruling 6: two ticked new rows "O Neil" and "O\'Neil" — the lower one asks, and "Use" ends at one client', async ({ page }) => {
    const fake: Fake = { clients: [{ id: 1, name: 'Galerie Nord' }], hidden: [], payers: [payer('O Neil'), payer("O'Neil")], requests: [] };
    await open(page, fake);
    await check(page, 0).check();
    await check(page, 1).check();
    await expect(lineOf(page, 0)).toHaveText('Not in your client book yet: it will be added.');
    await expect(lineOf(page, 1)).toHaveText('Close to a row above:');
    await expect(buttonsOf(page, 1)).toHaveText(['Use O Neil', 'Add “O\'Neil” as a new client']);
    await expect(hint(page)).toHaveText("Choose Use or Add for O'Neil");
    await expect(save(page)).toBeDisabled();

    // Unticking the row above takes the question away; ticking it brings it back.
    await check(page, 0).uncheck();
    await expect(lineOf(page, 1)).toHaveText('Not in your client book yet: it will be added.');
    await check(page, 0).check();
    await expect(lineOf(page, 1)).toHaveText('Close to a row above:');

    await rows(page).nth(1).locator('[data-test="payers-row-book-use-row"]').click();
    await expect(lineOf(page, 1)).toHaveText('Same name as a payer above: one client is added for all of them.');
    await expect(save(page)).toHaveText('Add to client book (1)');
    await save(page).click();
    await expect.poll(() => posts(fake).length).toBe(1);
    expect(posts(fake)[0].map((r: Json) => r.new_client_name)).toEqual(['O Neil', 'O Neil']);
  });

  test('ruling 6: "Add … as a new client" on the row question adds two clients', async ({ page }) => {
    const fake: Fake = { clients: [], hidden: [], payers: [payer('O Neil'), payer("O'Neil")], requests: [] };
    await open(page, fake);
    await check(page, 0).check();
    await check(page, 1).check();
    await rows(page).nth(1).locator('[data-test="payers-row-book-add-new-row"]').click();
    await expect(lineOf(page, 1)).toHaveText('Save adds “O\'Neil” as a new client.');
    await expect(hint(page)).toHaveCount(0);
    await expect(save(page)).toHaveText('Add to client book (2)');
  });

  test('a row close to a client and letters-equal to a row above is asked twice, the book first', async ({ page }) => {
    const fake: Fake = { clients: [{ id: 5, name: 'Mac Donalds' }], hidden: [], payers: [payer('Mac Donald'), payer('MacDonald')], requests: [] };
    await open(page, fake);
    await check(page, 0).check();
    await rows(page).nth(0).locator('[data-test="payers-row-book-add-new"]').click();
    await check(page, 1).check();
    // The book's question first.
    await expect(lineOf(page, 1)).toHaveText('Close to a client in your book:');
    await expect(buttonsOf(page, 1)).toHaveText(['Use Mac Donalds', 'Add “MacDonald” as a new client']);
    await rows(page).nth(1).locator('[data-test="payers-row-book-add-new"]').click();
    // Then the row's: one press never answers both.
    await expect(lineOf(page, 1)).toHaveText('Close to a row above:');
    await expect(buttonsOf(page, 1)).toHaveText(['Use Mac Donald', 'Add “MacDonald” as a new client']);
    await expect(hint(page)).toHaveText('Choose Use or Add for MacDonald');
  });

  test('ruling 8: a row refused because its client exists offers it, and the primary waits', async ({ page }) => {
    const fake: Fake = { clients: [], hidden: [{ id: 7, name: 'Li-Na Wu' }], payers: [payer('Luca Beispiel'), payer('Li Na Wu')], requests: [] };
    await open(page, fake);
    await check(page, 0).check();
    await check(page, 1).check();
    await save(page).click();
    const error = rows(page).nth(1).locator('[data-test="payers-row-error"]');
    await expect(error).toHaveText('Li-Na Wu is already in your client book.');
    await expect(buttonsOf(page, 1)).toHaveText(['Use Li-Na Wu']);
    await expect(lineOf(page, 1)).toHaveCount(0);
    await expect(hint(page)).toHaveText('Choose Use for Li Na Wu, or change the name.');
    await expect(save(page)).toBeDisabled();

    await rows(page).nth(1).locator('[data-test="payers-row-book-use-7"]').click();
    await expect(error).toHaveCount(0);
    await expect(lineOf(page, 1)).toHaveText('In your client book.');
    await expect(hint(page)).toHaveCount(0);
    await save(page).click();
    await expect.poll(() => posts(fake).length).toBe(2);
    expect(posts(fake)[1][1]).toEqual({ payment_ids: fake.payers[1].payment_ids, client_id: 7 });
  });

  test('two ticked new rows: "A-B Co" and "A B Co" are one client; "A.B. Co" and "AB Co" ask about the row above', async ({ page }) => {
    const fake: Fake = { clients: [], hidden: [], payers: [payer('A-B Co'), payer('A B Co'), payer('A.B. Co'), payer('AB Co')], requests: [] };
    await open(page, fake);
    // Same words form: one client, no question.
    await check(page, 0).check();
    await check(page, 1).check();
    await expect(lineOf(page, 1)).toHaveText('Same name as a payer above: one client is added for all of them.');
    await expect(buttonsOf(page, 1)).toHaveText(['Add as a second A B Co']);
    await expect(save(page)).toHaveText('Add to client book (1)');
    await check(page, 0).uncheck();
    await check(page, 1).uncheck();
    // Same letters, other words: ruling 6's question.
    await check(page, 2).check();
    await check(page, 3).check();
    await expect(lineOf(page, 2)).toHaveText('Not in your client book yet: it will be added.');
    await expect(lineOf(page, 3)).toHaveText('Close to a row above:');
    await expect(buttonsOf(page, 3)).toHaveText(['Use A.B. Co', 'Add “AB Co” as a new client']);
    await expect(hint(page)).toHaveText('Choose Use or Add for AB Co');
    await expect(save(page)).toBeDisabled();
  });
});
