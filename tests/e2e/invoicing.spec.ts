import { test, expect, type Page, type Route } from '@playwright/test';
import {
  seedAdminSession,
  seedTrustedSessionAs,
  dismissMobileSidebarIfPresent,
} from './helpers/mockBackend';
import { openWaysIn } from './helpers/waysIn';

/** Invoices app for its owner vinoly (system_3 #8367-B3, #8633): issuer profile, clients,
 *  PayPal import and categorisation, over aspirant-server's /api/invoicing/*
 *  (#8369, #8370). Every call is answered by an in-memory fake, and a
 *  catch-all /api/ → 404 is registered FIRST: `vite preview` proxies any
 *  unstubbed /api call to the live server, whose 401 would make the global
 *  interceptor sign the session out. */

type Json = Record<string, any>;

interface Fake {
  profile: Json;
  saved: boolean;
  clients: Json[];
  payments: Json[];
  requests: Array<{ method: string; path: string; body: string; contentType: string }>;
  importResponses: Array<{ status: number; body: Json }>;
  patchFailure?: { status: number; body: Json };
  /** #9873: a refusal for one payment id only, as a bulk action meets it. */
  patchFailures?: Record<number, { status: number; body: Json }>;
  forbidden?: boolean;
  /** #10438: the expense book behind /invoicing/expenses/import-paypal/confirm. */
  expenses?: Json[];
  expenseConfirmFailure?: { status: number; body: Json };
  /** system_3 #12306: prefix -> its next number, for every prefix in use. */
  nextNumbers?: Record<string, number>;
}

function newFake(over: Partial<Fake> = {}): Fake {
  return {
    profile: {
      full_name: 'Flower Example',
      address: 'Beispielstraße 1\n10117 Berlin',
      steuernummer: '12/345/67890',
      email: 'flower@example.test',
      is_kleinunternehmer: true,
      invoice_number_prefix: '2026',
      next_invoice_number: 1,
    },
    saved: true,
    clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin', email: '', paypal_email: 'pay@galerie.test' }],
    payments: [
      { id: 10, kind: 'incoming', transaction_id: 'TX1', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: 'pay@galerie.test', note: 'Wandbild Juli', category: 'uncategorised', client_id: 1 },
      { id: 11, kind: 'incoming', transaction_id: 'TX2', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', gross_cents: 5000, sender_name: 'Aunt', sender_email: 'aunt@example.test', note: 'Happy birthday', category: 'gift', client_id: null },
      { id: 12, kind: 'withdrawal', transaction_id: 'W1', paid_on: '2026-08-01T00:00:00Z', currency: 'EUR', gross_cents: 150000, sender_name: '', sender_email: '', note: '', category: 'uncategorised', client_id: null },
    ],
    requests: [],
    importResponses: [],
    ...over,
  };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mockInvoicing(page: Page, fake: Fake): Promise<void> {
  // A fixed 2026 day (#15430): the fixtures' invoice_number_prefix is '2026', and from
  // 1 January the Issuer line rightly adds "Invoice numbers still start with 2026."
  // (yearPrefix.js), which these layout and text checks do not expect.
  await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '', contentType: req.headers()['content-type'] || '' });
    if (fake.forbidden) return json(route, 403, { error: { code: 'forbidden', message: 'Insufficient permissions' } });

    if (path === '/invoicing/profile' && method === 'GET') return json(route, 200, { profile: fake.profile, saved: fake.saved, next_numbers: fake.nextNumbers || {} });
    if (path === '/invoicing/profile' && method === 'PUT') {
      const body = JSON.parse(req.postData() || '{}');
      if (body.invoice_number_prefix === 'bad/prefix') {
        return json(route, 400, { error: { code: 'invalid_prefix', field: 'invoice_number_prefix', limit: 20, message: 'invoice_number_prefix: must be 1-20 letters, digits or hyphens' } });
      }
      // As the server does (system_3 #12306): under a prefix in use the
      // app's number is stored, whatever was sent.
      const inUse = (fake.nextNumbers || {})[body.invoice_number_prefix];
      if (inUse) body.next_invoice_number = inUse;
      fake.profile = body;
      fake.saved = true;
      return json(route, 200, { profile: body, saved: true, next_numbers: fake.nextNumbers || {} });
    }
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/clients' && method === 'POST') {
      const client = { id: fake.clients.length + 100, ...JSON.parse(req.postData() || '{}') };
      fake.clients.push(client);
      return json(route, 201, { client });
    }
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    // #8375 (D1) loads the invoice list with the page; this spec has none.
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expense-categories' && method === 'GET') {
      const names = ['materials and supplies', 'travel', 'other'];
      return json(route, 200, { categories: names.map((name, i) => ({ id: i + 1, name, counts_as: name })) });
    }
    if (path === '/invoicing/expenses/import-paypal/confirm' && method === 'POST') {
      if (fake.expenseConfirmFailure) return json(route, fake.expenseConfirmFailure.status, fake.expenseConfirmFailure.body);
      fake.expenses = fake.expenses || [];
      const rows: Json[] = JSON.parse(req.postData() || '{}').rows;
      const base = fake.expenses.length;
      fake.expenses.push(...rows.map((row, i) => ({
        ...row, id: 900 + base + i, source: 'paypal', entry: 'import', client_id: null,
        reference: row.payee_name, paid_on: `${row.paid_on}T00:00:00Z`,
      })));
      return json(route, 200, { summary: { confirmed: rows.length, duplicates: 0 } });
    }
    // #10432: the Book tab reads the stored expenses.
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses || [] });
    // What the Book counts (system_3 #10635): the starting selection, Work only.
    if (path === '/invoicing/book/selection' && method === 'GET') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/payments/import' && method === 'POST') {
      const next = fake.importResponses.shift() || { status: 200, body: { summary: { rows_read: 0, imported: 0, duplicates: 0, skipped: 0, skipped_reasons: {}, withdrawals: 0 } } };
      return json(route, next.status, next.body);
    }
    const patchMatch = path.match(/^\/invoicing\/payments\/(\d+)$/);
    if (patchMatch && method === 'PATCH') {
      if (fake.patchFailure) return json(route, fake.patchFailure.status, fake.patchFailure.body);
      const oneFailure = fake.patchFailures && fake.patchFailures[Number(patchMatch[1])];
      if (oneFailure) return json(route, oneFailure.status, oneFailure.body);
      const p = fake.payments.find((x) => x.id === Number(patchMatch[1]));
      Object.assign(p!, JSON.parse(req.postData() || '{}'));
      return json(route, 200, { payment: p });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function openInvoicing(page: Page): Promise<void> {
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Invoices', level: 1 })).toBeVisible();
}

const csvFile = { name: 'activity.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Name\n') };

// A payment's category as either layout shows it: the inline select on a
// desktop, or the card's text on a phone (system_3 #11019-A4).
const categoryOf = (page: Page, txn: string) =>
  page.getByRole('combobox', { name: `Category for ${txn}` })
    .or(page.locator(`.payment-card[data-txn="${txn}"] [data-test="row-category"]`));

test.describe('#8367 Invoices app — profile, clients, import, categorisation', () => {
  test('the Invoices card is listed for vinoly and opens the app', async ({ page }) => {
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await page.goto('/member');
    await dismissMobileSidebarIfPresent(page);
    const card = page.locator('[data-test="member-personal-section"] .application-card', { hasText: 'Invoices' });
    await expect(card).toBeVisible();
    await card.click();
    await expect(page).toHaveURL(/\/member\/personal\/invoicing$/);
  });

  test('the issuer profile heads the page; an empty Steuernummer is flagged', async ({ page }) => {
    const fake = newFake();
    fake.profile.steuernummer = '';
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await expect(page.locator('[data-test="profile-name"]')).toHaveText('Flower Example');
    // system_3 #12276 review point 2: the badge names what issuing still needs.
    await expect(page.locator('[data-test="profile-missing"]')).toHaveText('Missing: Steuernummer, needed to issue');
    // The invoice-number sequence lives in the profile editor (§3.114
    // decision 5; Design ack c69874 item 3), not on the Issuer line.
    await expect(page.locator('[data-test="profile-next-number"]')).toHaveCount(0);
  });

  // system_3 #12276 (S2): with the profile complete, the Issuer is one muted
  // line under the title with no card, and its one control is a bordered
  // "Edit" that keeps c69874's accessible name (review point 1).
  test('a complete profile is one quiet line whose Edit opens the editor', async ({ page }) => {
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await expect(page.locator('[data-test="profile-card"]')).toHaveCount(0);
    const line = page.locator('[data-test="profile-line"]');
    await expect(line).toHaveText(/^Invoices are issued as Flower Example\s*Edit$/);
    const edit = page.getByRole('button', { name: 'Edit profile: Flower Example', exact: true });
    await expect(edit).toHaveCount(1);
    await expect(edit).toHaveText('Edit');
    await expect(edit).toHaveClass(/btn--secondary/);
    await expect(edit).toHaveClass(/btn--size-sm/);
    // The name is text, not part of the control.
    await expect(line.getByRole('button')).toHaveCount(1);
    // On a phone Edit is a 44px target.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(Math.round((await edit.boundingBox())!.height), 'Edit on a phone').toBeGreaterThanOrEqual(44);
    await edit.click();
    await expect(page.locator('[data-test="profile-form"]')).toBeVisible();
  });

  // #12276 review point 2: "complete" is what issuing needs, a name, an
  // address and a Steuernummer; anything less keeps the card, which says
  // what is missing, with the same bordered door (review point 1).
  for (const c of [
    { name: 'no profile saved', saved: false, profile: {}, text: 'No profile yet. Add who issues your invoices', badge: 'Missing: needed to issue', label: 'Edit profile: no profile yet. Missing: needed to issue' },
    { name: 'no Steuernummer', saved: true, profile: { steuernummer: '' }, text: 'Flower Example', badge: 'Missing: Steuernummer, needed to issue', label: 'Edit profile: Flower Example. Missing: Steuernummer, needed to issue' },
    { name: 'no address', saved: true, profile: { address: ' ' }, text: 'Flower Example', badge: 'Missing: address, needed to issue', label: 'Edit profile: Flower Example. Missing: address, needed to issue' },
    { name: 'an empty name', saved: true, profile: { full_name: '' }, text: 'No name yet', badge: 'Missing: full name, needed to issue', label: 'Edit profile: no name yet. Missing: full name, needed to issue' },
    { name: 'all three', saved: true, profile: { full_name: '', address: '', steuernummer: '' }, text: 'No name yet', badge: 'Missing: full name, address and Steuernummer, needed to issue', label: 'Edit profile: no name yet. Missing: full name, address and Steuernummer, needed to issue' },
  ]) {
    test(`an incomplete profile keeps the card: ${c.name}`, async ({ page }) => {
      const fake = newFake({ saved: c.saved });
      fake.profile = c.saved ? { ...fake.profile, ...c.profile } : {};
      await mockInvoicing(page, fake);
      await seedTrustedSessionAs(page, 'vinoly');
      await openInvoicing(page);

      const card = page.locator('[data-test="profile-card"]');
      await expect(card).toBeVisible();
      await expect(page.locator('[data-test="profile-line"]')).toHaveCount(0);
      await expect(card).toContainText(c.text);
      await expect(card.locator('[data-test="profile-missing"]')).toHaveText(c.badge);
      const edit = card.getByRole('button');
      await expect(edit).toHaveCount(1);
      await expect(edit).toHaveText('Edit');
      await expect(edit).toHaveAccessibleName(c.label);
      await expect(edit).toHaveClass(/btn--secondary/);
      await edit.click();
      await expect(page.locator('[data-test="profile-form"]')).toBeVisible();
    });
  }

  // system_3 #11019-A1 (Design ack c69874 item 4): the intro shows only when
  // every read answered and nothing is recorded, removed rows included.
  test('the intro shows only before first use', async ({ page }) => {
    await mockInvoicing(page, newFake({ clients: [], payments: [], expenses: [] }));
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);
    // The lead names money in and out, every source, and the invoices (moved
    // here from invoicing-transactions.spec.ts, whose fixture is never empty).
    await expect(page.locator('[data-test="invoicing-intro"]')).toHaveText(
      'Record money in and out from PayPal, N26 or by hand, mark what was for your work, and issue invoices for it.',
    );

    const used = await page.context().newPage();
    await mockInvoicing(used, newFake());
    await seedTrustedSessionAs(used, 'vinoly');
    await openInvoicing(used);
    await expect(used.locator('[data-test="profile-line"]')).toBeVisible();
    await expect(used.locator('[data-test="invoicing-intro"]')).toHaveCount(0);
  });

  test('a removed transaction is a use: no intro', async ({ page }) => {
    await mockInvoicing(page, newFake({ clients: [], payments: [], expenses: [] }));
    // Only the removed read finds a row; the active list stays empty.
    await page.route(/\/api\/invoicing\/payments\?.*removed=true/, (route) =>
      json(route, 200, { payments: [{ id: 9, transaction_id: 'R1', removed_at: '2026-11-01T00:00:00Z', gross_cents: 100, currency: 'EUR' }] }));
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);
    await expect(page.locator('[data-test="profile-line"]')).toBeVisible();
    await expect(page.locator('[data-test="payments-empty"]')).toBeVisible();
    await expect(page.locator('[data-test="invoicing-intro"]')).toHaveCount(0);
  });

  test('a failed read is not a first use: no intro', async ({ page }) => {
    await mockInvoicing(page, newFake({ clients: [], payments: [], expenses: [] }));
    await page.route(/\/api\/invoicing\/expenses$/, (route) =>
      json(route, 500, { error: { code: 'internal', message: 'x' } }));
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);
    await expect(page.locator('[data-test="profile-line"]')).toBeVisible();
    await expect(page.locator('[data-test="invoicing-intro"]')).toHaveCount(0);
  });

  // #8401: a global `.card` rule in style.css matched AspCard's root and
  // added 32px on top of the padding prop. padding="md" must inset the body
  // by the 2px border plus 16px, at this project's width, in both themes.
  test('the profile card insets its body by the padding prop alone', async ({ page }) => {
    const fake = newFake();
    // The card is drawn only while something is missing (system_3 #12276).
    fake.profile.steuernummer = '';
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    for (const theme of ['light', 'dark'] as const) {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await page.emulateMedia({ colorScheme: theme });
      await openInvoicing(page);
      const m = await page.locator('[data-test="profile-card"]').evaluate((card) => {
        const body = card.querySelector('.card__body') as HTMLElement;
        const inset = body.getBoundingClientRect().left + parseFloat(getComputedStyle(body).paddingLeft) - card.getBoundingClientRect().left;
        return { inset, rootPadding: getComputedStyle(card).paddingLeft };
      });
      expect(m, theme).toEqual({ inset: 18, rootPadding: '0px' });
    }
  });

  test('editing the profile PUTs it; a server refusal stays in the dialog', async ({ page }) => {
    const fake = newFake();
    // Start without a Steuernummer, so saving one visibly clears the badge.
    fake.profile.steuernummer = '';
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);
    await expect(page.locator('[data-test="profile-missing"]')).toBeVisible();

    await page.locator('[data-test="profile-edit"]').click();
    const form = page.locator('[data-test="profile-form"]');
    await form.getByLabel(/^Invoice number prefix/).fill('bad/prefix');
    await page.locator('[data-test="profile-save"]').click();
    // At the prefix it is about, in zir words (system_3 #12300).
    await expect(form.locator('.field').filter({ has: page.getByLabel(/^Invoice number prefix/) })).toContainText('Use 1 to 20 letters, digits or hyphens.');
    await expect(form).toBeVisible();

    await form.getByLabel(/^Invoice number prefix/).fill('2026');
    await form.getByLabel(/^Steuernummer \(Tax number\)/).fill('98/765/43210');
    await page.locator('[data-test="profile-save"]').click();
    await expect(form).toBeHidden();
    // The value lives in the editor since the Issuer became one line (system_3
    // #11019-A1); the line shows only whether it is missing. Saving it clears
    // the badge, and the editor shows the value saved.
    // Complete now: the card gives way to the quiet line (system_3 #12276).
    await expect(page.locator('[data-test="profile-missing"]')).toHaveCount(0);
    await expect(page.locator('[data-test="profile-line"]')).toBeVisible();
    await page.locator('[data-test="profile-edit"]').click();
    await expect(form.getByLabel(/^Steuernummer \(Tax number\)/)).toHaveValue('98/765/43210');
    const put = fake.requests.filter((r) => r.method === 'PUT' && r.path === '/invoicing/profile').pop()!;
    expect(JSON.parse(put.body)).toMatchObject({ steuernummer: '98/765/43210', invoice_number_prefix: '2026', next_invoice_number: 1, is_kleinunternehmer: true });
  });

  // system_3 #12306 rulings 3 and 4, with the review's point 4: while
  // invoices exist under the prefix in the field, the app sets the next
  // number and the field says so; an unused prefix opens it.
  test('the next number is the app\'s under a prefix in use, and ze sets it for a new prefix', async ({ page }) => {
    const fake = newFake({ nextNumbers: { '2026': 8, R: 3 } });
    fake.profile.next_invoice_number = 8;
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);
    await page.locator('[data-test="profile-edit"]').click();
    const form = page.locator('[data-test="profile-form"]');
    const prefix = form.getByLabel(/^Invoice number prefix/);
    // data-test sits on the input; its hint is on the field around it. A
    // filter's `has` is queried inside each match, so it takes the bare
    // selector, not a locator chained from the form.
    const LOCKED = '[data-test="profile-next-number-locked"]';
    const OWN = '[data-test="profile-next-number"]';
    const locked = form.locator(LOCKED);
    const own = form.locator(OWN);
    const fieldOf = (selector: string) => form.locator('.field').filter({ has: page.locator(selector) });

    await expect(locked).toBeDisabled();
    await expect(locked).toHaveValue('8');
    await expect(fieldOf(LOCKED)).toContainText('Set by the app: invoices are already issued under “2026”.');
    await expect(own).toHaveCount(0);

    // Leaving the prefixes in use opens the field at 1, once: the next
    // letter of the prefix does not reset what ze typed.
    await prefix.press('End');
    await prefix.press('Backspace');
    await expect(own).toHaveValue('1');
    await expect(fieldOf(OWN)).toContainText('The first invoice with this prefix gets this number.');
    await prefix.press('7');
    await expect(prefix).toHaveValue('2027');
    await own.fill('5');
    // Back in the prefix field the caret goes to the end first: a focus
    // alone may leave it at the start.
    await prefix.press('End');
    await prefix.press('Backspace');
    await expect(prefix).toHaveValue('202');
    await expect(own).toHaveValue('5');
    // Back to a prefix in use: the app's number; away again: zirs.
    await prefix.press('6');
    await expect(prefix).toHaveValue('2026');
    await expect(locked).toHaveValue('8');
    await prefix.press('Backspace');
    await prefix.press('8');
    await expect(prefix).toHaveValue('2028');
    await expect(own).toHaveValue('5');
    // Another prefix in use shows its own number.
    await prefix.fill('R');
    await expect(locked).toHaveValue('3');
    await expect(fieldOf(LOCKED)).toContainText('“R”');
    // The server counts a prefix in any case as one: "r" is "R" in use.
    await prefix.fill('r');
    await expect(locked).toHaveValue('3');
    await expect(own).toHaveCount(0);

    // Saving under a prefix in use sends the app's number.
    await prefix.fill('2026');
    await page.locator('[data-test="profile-save"]').click();
    await expect(form).toBeHidden();
    let put = fake.requests.filter((r) => r.method === 'PUT' && r.path === '/invoicing/profile').pop()!;
    expect(JSON.parse(put.body)).toMatchObject({ invoice_number_prefix: '2026', next_invoice_number: 8 });

    // Saving a new prefix sends zir number.
    await page.locator('[data-test="profile-edit"]').click();
    await prefix.fill('2027');
    await own.fill('4');
    await page.locator('[data-test="profile-save"]').click();
    await expect(form).toBeHidden();
    put = fake.requests.filter((r) => r.method === 'PUT' && r.path === '/invoicing/profile').pop()!;
    expect(JSON.parse(put.body)).toMatchObject({ invoice_number_prefix: '2027', next_invoice_number: 4 });
  });

  // system_3 #12306 ruling 5: one note for the group, under its heading.
  test('"Not printed on invoices." stands under Social media, before both fields', async ({ page }) => {
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);
    await page.locator('[data-test="profile-edit"]').click();
    const group = page.locator('[data-test="profile-social-group"]');
    const note = group.locator('[data-test="profile-social-note"]');
    await expect(note).toHaveText('Not printed on invoices.');
    const order = await group.evaluate((g) => [...g.querySelectorAll('legend, [data-test="profile-social-note"], [data-test="profile-instagram"], [data-test="profile-telegram"]')].map((e) => e.getAttribute('data-test') || e.tagName));
    expect(order).toEqual(['LEGEND', 'profile-social-note', 'profile-instagram', 'profile-telegram']);
    const telegramField = group.locator('.field').filter({ has: page.locator('[data-test="profile-telegram"]') });
    await expect(telegramField).not.toContainText('Not printed on invoices.');
  });

  test('adding a client POSTs it; the name is required, the address is not', async ({ page }) => {
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);
    await page.getByRole('tab', { name: 'Clients' }).click();

    await page.locator('[data-test="client-add"]').click();
    const form = page.locator('[data-test="client-form"]');
    // #9835: the address is optional up to 250 € gross, and the form says so.
    await expect(form).toContainText('Needed for invoices over 250 € gross.');
    await page.locator('[data-test="client-save"]').click();
    // At the Name field, with focus there (system_3 #12264, #12298).
    const name = form.getByLabel('Name');
    await expect(name).toBeFocused();
    await expect(page.locator(`[id="${await name.getAttribute('aria-describedby')}"]`)).toHaveText('A client needs a name.');
    await expect(page.locator('[data-test="client-error"]')).toHaveCount(0);
    expect(fake.requests.some((r) => r.method === 'POST' && r.path === '/invoicing/clients')).toBe(false);

    await form.getByLabel('Name').fill('Anna Example');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toBeHidden();
    const row = page.locator('[data-test="client-row"]', { hasText: 'Anna Example' });
    await expect(row).toBeVisible();
    await expect(row.locator('[data-test="client-no-address"]')).toHaveText('No postal address');
    const post = fake.requests.find((r) => r.method === 'POST' && r.path === '/invoicing/clients')!;
    expect(JSON.parse(post.body)).toMatchObject({ name: 'Anna Example', address: '' });

    await page.locator('[data-test="client-add"]').click();
    await form.getByLabel('Name').fill('Bert Example');
    await form.getByLabel('Postal address').fill('Weg 1\n10115 Berlin');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toBeHidden();
    const post2 = fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/clients').pop()!;
    expect(JSON.parse(post2.body)).toMatchObject({ name: 'Bert Example', address: 'Weg 1\n10115 Berlin' });
  });

  // Each noun takes its count, as the N26 line's do (system_3 #12308 row 1,
  // review point 6).
  for (const c of [
    { rows: 1, withdrawals: 1, line: 'PayPal CSV: read 1 row: 1 imported (including 1 bank withdrawal), 0 already imported, 0 skipped.' },
    { rows: 3, withdrawals: 2, line: 'PayPal CSV: read 3 rows: 3 imported (including 2 bank withdrawals), 0 already imported, 0 skipped.' },
  ]) {
    test(`#12308 the PayPal line counts ${c.rows} row(s) and ${c.withdrawals} withdrawal(s) in their own number`, async ({ page }) => {
      const fake = newFake({
        importResponses: [{ status: 200, body: { summary: { rows_read: c.rows, imported: c.rows, duplicates: 0, skipped: 0, withdrawals: c.withdrawals, skipped_reasons: {} } } }],
      });
      await mockInvoicing(page, fake);
      await seedTrustedSessionAs(page, 'vinoly');
      await openInvoicing(page);
      await page.locator('[data-test="payments-file"]').setInputFiles(csvFile);
      await expect(page.locator('[data-test="import-summary"] .summary__line')).toHaveText(c.line);
    });
  }

  test('importing a CSV uploads it as multipart "file" and shows the summary', async ({ page }) => {
    const fake = newFake({
      importResponses: [{ status: 200, body: { summary: { rows_read: 9, imported: 3, duplicates: 0, skipped: 6, withdrawals: 1, skipped_reasons: { fee: 1, currency_conversion: 2, bank_topup: 1, not_completed: 1, outgoing: 1 } } } }],
    });
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await page.locator('[data-test="payments-file"]').setInputFiles(csvFile);
    const summary = page.locator('[data-test="import-summary"]');
    // One import-state region serves both imports, so the line names its source (design_agent c60358).
    await expect(summary).toContainText('PayPal CSV: read 9 rows');
    await expect(summary).toContainText('3 imported');
    // The whole line, punctuation included (system_3 #10040).
    await expect(summary.locator('.summary__line')).toHaveText('PayPal CSV: read 9 rows: 3 imported (including 1 bank withdrawal), 0 already imported, 6 skipped.');
    await expect(summary).toContainText('2 × currency conversion');
    const upload = fake.requests.find((r) => r.path === '/invoicing/payments/import')!;
    expect(upload.contentType).toContain('multipart/form-data');
    expect(upload.body).toContain('name="file"; filename="activity.csv"');
    expect(upload.body).not.toContain('name="date_order"');
  });

  // #10567: a failed PayPal file the server kept a copy of says until when,
  // in zir calendar day (23:30Z on the 18th is the 19th in Berlin); one it
  // kept no copy of says nothing more (design_agent c65231 on #10536).
  test('a failed file with a kept copy says until when; without one, the error alone', async ({ page }) => {
    const fake = newFake({
      importResponses: [
        { status: 400, body: { error: { code: 'not_paypal_export', message: 'not a PayPal activity export: missing column(s) gross', field: 'file' }, copy_expires_at: '2026-11-18T23:30:00Z' } },
        // The server's own 413 keeps its sentence; the proxy's, with no code,
        // says the file is too large to send (system_3 #12300 review point 1).
        { status: 413, body: { error: { code: 'too_large', message: 'This file is larger than 5 MB.' } } },
        { status: 413, body: {} },
        { status: 200, body: { summary: { rows_read: 0, imported: 0, duplicates: 0, skipped: 0, withdrawals: 0, skipped_reasons: {}, format: 'csv' } } },
        { status: 200, body: { summary: { rows_read: 0, imported: 0, duplicates: 0, skipped: 0, withdrawals: 0, skipped_reasons: {}, format: 'csv', copy_expires_at: '2026-11-18T10:00:00Z' } } },
      ],
    });
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    const input = page.locator('[data-test="payments-file"]');
    const error = page.locator('[data-test="import-error"]');
    await input.setInputFiles(csvFile);
    await expect(error).toHaveText(
      "PayPal file: this is not PayPal's activity export. Choose the CSV or Excel export from PayPal's activity download. A copy is kept until 19 Nov 2026 so this can be fixed; only the administrator can open it.",
    );

    await input.setInputFiles(csvFile);
    await expect(error).toHaveText('This file is larger than 5 MB.');

    await input.setInputFiles(csvFile);
    await expect(error).toHaveText('This file is too large to send.');

    const copyLine = page.locator('[data-test="paypal-summary-copy-kept"]');
    await input.setInputFiles(csvFile);
    await expect(page.locator('[data-test="import-summary"]')).toContainText('read 0 rows');
    await expect(copyLine).toHaveCount(0);

    await input.setInputFiles(csvFile);
    await expect(copyLine).toHaveText('A copy is kept until 18 Nov 2026 so this can be fixed; only the administrator can open it.');
  });

  test('an ambiguous-date file asks which order, then re-uploads with date_order', async ({ page }) => {
    const fake = newFake({
      importResponses: [
        { status: 400, body: { error: { code: 'date_order_ambiguous', message: 'every date reads both ways' } } },
        { status: 200, body: { summary: { rows_read: 1, imported: 1, duplicates: 0, skipped: 0, withdrawals: 0, skipped_reasons: {} } } },
      ],
    });
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await page.locator('[data-test="payments-file"]').setInputFiles(csvFile);
    await expect(page.locator('[data-test="date-order"]')).toBeVisible();
    await expect(page.locator('[data-test="import-summary"]')).toHaveCount(0);
    await page.locator('[data-test="date-order-dmy"]').click();
    await expect(page.locator('[data-test="import-summary"]')).toContainText('1 imported');
    // With no withdrawals the comma follows "imported" directly (#10040: it
    // read "1 imported , 0 already imported").
    await expect(page.locator('[data-test="import-summary"] .summary__line')).toHaveText(/ 1 imported, \d+ already imported, \d+ skipped\.\s*$/);
    await expect(page.locator('[data-test="date-order"]')).toHaveCount(0);
    const uploads = fake.requests.filter((r) => r.path === '/invoicing/payments/import');
    expect(uploads).toHaveLength(2);
    expect(uploads[1].body).toMatch(/name="date_order"\r\n\r\ndmy/);
  });

  test('choosing a category PATCHes it; a server refusal is shown', async ({ page }) => {
    // The inline category select is desktop only since system_3 #11019-A4
    // (Design ack c69874 item 5): on a phone the card reads as text and the
    // category changes in Edit payment (invoicing-edit-payment.spec.ts).
    test.skip((page.viewportSize()?.width ?? 1280) < 640, 'inline category select is desktop only');
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    const category = page.getByRole('combobox', { name: 'Category for TX1' });
    await category.click();
    await page.getByRole('option', { name: 'Paid work' }).click();
    await expect(category).toContainText('Paid work');
    const patch = fake.requests.find((r) => r.method === 'PATCH' && r.path === '/invoicing/payments/10')!;
    expect(JSON.parse(patch.body)).toEqual({ category: 'paid_work' });

    fake.patchFailure = { status: 409, body: { error: { code: 'payment_on_issued_invoice', message: 'payment is on issued invoice 3; cancel that invoice before changing its category' } } };
    await category.click();
    await page.getByRole('option', { name: 'Gift' }).click();
    // The page showed the payment as free: it is stale (c77188 group 7). The
    // reason stands under the row, not at the foot of the list (system_3
    // #12317 ruling 4).
    await expect(page.locator('[data-test="payment-error"]')).toHaveCount(0);
    await expect(page.locator('[data-test="row-category-refused"]')).toHaveText('This was changed since the page loaded. Reload the page to see it as it is now.');
    await expect(category).toContainText('Paid work');
  });

  // #9940-A1 (operator c61402): a PayPal-into-N26 transfer can never be paid
  // work (the PayPal payments it sums are), so Paid work is disabled and the
  // row says why, instead of a round trip through a failed PATCH.
  test('a PayPal-into-N26 transfer has Paid work disabled, with a reason', async ({ page }) => {
    // The inline category select is desktop only since system_3 #11019-A4
    // (Design ack c69874 item 5): on a phone the card reads as text and the
    // category changes in Edit payment (invoicing-edit-payment.spec.ts).
    test.skip((page.viewportSize()?.width ?? 1280) < 640, 'inline category select is desktop only');
    const fake = newFake({
      payments: [
        { id: 13, kind: 'incoming', source: 'n26', transaction_id: 'TX3', paid_on: '2026-07-23T00:00:00Z', currency: 'EUR', gross_cents: 40000, sender_name: 'PAYPAL / INSTANT TRANSFER', sender_email: '', note: '', category: 'uncategorised', client_id: null },
      ],
    });
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await expect(page.locator('[data-test="payment-no-paid-work-reason"]')).toHaveText('Not paid work -- the PayPal payments it sums are, in the PayPal import');
    const category = page.getByRole('combobox', { name: 'Category for TX3' });
    await category.click();
    await expect(page.getByRole('option', { name: 'Paid work' })).toHaveAttribute('aria-disabled', 'true');
    await page.getByRole('option', { name: 'Gift' }).click();
    await expect(category).toContainText('Gift');
    expect(JSON.parse(fake.requests.find((r) => r.method === 'PATCH')!.body)).toEqual({ category: 'gift' });
  });

  // #8402: an AspSelect in the payments table opened into AspDataTable's
  // scroll box, so with the row near the window bottom the panel flipped up
  // and "Paid work" sat behind the table's edge, unreachable by mouse. The
  // hit test is what a pointer would get.
  test('near the window bottom the category options are on top and clickable', async ({ page }) => {
    // The inline category select is desktop only since system_3 #11019-A4
    // (Design ack c69874 item 5): on a phone the card reads as text and the
    // category changes in Edit payment (invoicing-edit-payment.spec.ts).
    test.skip((page.viewportSize()?.width ?? 1280) < 640, 'inline category select is desktop only');
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    const category = page.getByRole('combobox', { name: 'Category for TX1' });
    await category.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().bottom - (window.innerHeight - 60)));
    await category.click();
    const option = page.getByRole('option', { name: 'Paid work' });
    const onTop = await option.evaluate((o) => {
      const r = o.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top === o || o.contains(top);
    });
    expect(onTop, '"Paid work" is the element under the pointer').toBe(true);
    await option.click();
    await expect(category).toContainText('Paid work');
  });

  test('withdrawals are not listed as payments to categorise', async ({ page }) => {
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await expect(page.locator('[data-test="payment-row"]')).toHaveCount(2);
    await expect(page.locator('[data-test="payment-row"][data-txn="W1"]')).toHaveCount(0);
  });

  test('empty states: no payments, no clients', async ({ page }) => {
    const fake = newFake({ payments: [], clients: [] });
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await expect(page.locator('[data-test="payments-empty"]')).toBeVisible();
    await page.getByRole('tab', { name: 'Clients' }).click();
    await expect(page.locator('[data-test="clients-empty"]')).toBeVisible();
  });

  test('payer-written text renders as text, never as markup', async ({ page }) => {
    const fake = newFake();
    fake.payments[0].note = '<img src=x onerror="window.__xss=1">';
    fake.payments[0].sender_name = '<b>bold?</b>';
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    const row = page.locator('[data-test="payment-row"][data-txn="TX1"]');
    await expect(row).toContainText('<img src=x onerror="window.__xss=1">');
    await expect(row).toContainText('<b>bold?</b>');
    await expect(row.locator('img')).toHaveCount(0);
    await expect(row.locator('b')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  });

  test('a non-owner reaching the URL gets a no-access state, not a broken page', async ({ page }) => {
    const fake = newFake({ forbidden: true });
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'robert');
    await openInvoicing(page);
    // system_3 #12296 ruling 1 (design ack c83088): one heading that promises
    // nothing, and no second line naming an administrator.
    const refusal = page.locator('[data-test="invoicing-forbidden"]');
    await expect(refusal.locator('.empty-state__heading')).toHaveText(
      'The Invoices app is not available to your account',
    );
    await expect(refusal.locator('.empty-state__message')).toHaveCount(0);
    await expect(refusal).not.toContainText('administrator');
  });

  test('an Admin sees the app too', async ({ page }) => {
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedAdminSession(page);
    await openInvoicing(page);
    await expect(page.locator('[data-test="profile-name"]')).toHaveText('Flower Example');
  });

  // system_3 #12296 ruling 2, as its review amends it: every read is the
  // signed-in user's, so an Admin who is not the owner is told the book is
  // their own, at first use and after. The owner is never told.
  const NOT_OWNER =
    "This is your own book, separate from every other account's. You cannot see another account's invoices here.";
  const books: Array<[string, Partial<Fake>]> = [
    ['an empty book', { clients: [], payments: [], expenses: [], saved: false, profile: {} }],
    ['a book in use', {}],
  ];
  for (const [label, over] of books) {
    test(`an Admin who is not the owner is told it is their own book: ${label}`, async ({ page }) => {
      await mockInvoicing(page, newFake(over));
      await seedAdminSession(page);
      await openInvoicing(page);
      const line = page.locator('[data-test="invoicing-not-owner"]');
      await expect(line).toHaveText(NOT_OWNER);
      // Under the title, above everything the book holds.
      const [title, under, issuer] = await Promise.all([
        page.locator('h1').boundingBox(),
        line.boundingBox(),
        page.locator('[data-test="profile-edit"]').first().boundingBox(),
      ]);
      expect(under!.y).toBeGreaterThan(title!.y);
      expect(under!.y).toBeLessThan(issuer!.y);
    });
  }

  // design ack c83088, Q2: with no name stored the page cannot know whose
  // book it is, so it says nothing rather than tell the owner it is theirs.
  test('with no user_name stored, no line', async ({ page }) => {
    await mockInvoicing(page, newFake());
    await seedAdminSession(page);
    await page.addInitScript(() => localStorage.removeItem('user_name'));
    await openInvoicing(page);
    await expect(page.locator('[data-test="profile-edit"]').first()).toBeVisible();
    await expect(page.locator('[data-test="invoicing-not-owner"]')).toHaveCount(0);
  });

  test('the owner is never told', async ({ page }) => {
    for (const over of books.map(([, o]) => o)) {
      await mockInvoicing(page, newFake(over));
      await seedTrustedSessionAs(page, 'vinoly');
      await openInvoicing(page);
      await expect(page.locator('[data-test="profile-edit"]').first()).toBeVisible();
      await expect(page.locator('[data-test="invoicing-not-owner"]')).toHaveCount(0);
    }
  });
});

/** #9873 (from #9862): PayPal Excel import, and one selection with two
 *  actions on it, Set category for any rows and Create invoice for Paid work
 *  only (design_agent c60951 on system_3 #9873). */
const xlsxFile = {
  name: 'activity.xlsx',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  buffer: Buffer.from('PK\x03\x04'),
};

function threeIncoming(): Fake {
  const fake = newFake();
  fake.payments.splice(2, 0, { id: 13, kind: 'incoming', transaction_id: 'TX3', paid_on: '2026-07-22T00:00:00Z', currency: 'EUR', gross_cents: 9000, sender_name: 'Noa', sender_email: 'noa@example.test', note: 'tattoo', category: 'uncategorised', client_id: null });
  return fake;
}

const selectAll = (page: Page) => page.getByRole('checkbox', { name: /^Select all (shown rows|\d+ shown)$/ });
const bulk = (page: Page) => page.locator('[data-test="bulk-category"]');

async function setBulkCategory(page: Page, label: string): Promise<void> {
  await bulk(page).click();
  await page.getByRole('option', { name: label }).click();
}

// Below 640px the trigger's visible text is the short form ("Set category
// (N)"); above it, the words stay ("Set category of N selected"). These
// tests are about the count a write touches, not the phone bar's own
// layout (system_3 #11371's own suite covers that), so either form passes.
const setCategoryText = (n: number) => new RegExp(`Set category \\(?(?:of )?${n}(?: selected|\\))`);

test.describe('#9873 Payments: PayPal Excel, set the category of several at once', () => {
  test('an Excel file is offered, uploaded, and named on every PayPal line', async ({ page }) => {
    const fake = newFake({
      importResponses: [
        { status: 200, body: { summary: { rows_read: 9, imported: 3, duplicates: 0, skipped: 6, withdrawals: 1, refunds: 1, format: 'xlsx', skipped_reasons: { reversal: 1, reversed: 1, fee: 4 } } } },
        { status: 400, body: { error: { code: 'invalid_xlsx', message: 'not an Excel workbook (.xlsx)' } } },
      ],
    });
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    const input = page.locator('[data-test="payments-file"]');
    await expect(input).toHaveAttribute('accept', /\.xlsx/);
    await expect(input).toHaveAttribute('aria-label', 'PayPal activity CSV or Excel file');
    await openWaysIn(page);
    await expect(page.locator('[data-test="payments-import"]')).toHaveText('Import PayPal file');
    await input.setInputFiles(xlsxFile);
    const summary = page.locator('[data-test="import-summary"]');
    await expect(summary).toContainText('PayPal Excel file: read 9 rows');
    await expect(summary).toContainText('1 set to Refund');
    await expect(summary).toContainText('1 × reversal (a bounce or cancellation)');
    await expect(summary).toContainText('1 × row a reversal cancelled');
    const upload = fake.requests.find((r) => r.path === '/invoicing/payments/import')!;
    expect(upload.body).toContain('filename="activity.xlsx"');

    await input.setInputFiles(xlsxFile);
    await expect(page.locator('[data-test="import-error"]')).toHaveText(
      'PayPal file: this file could not be read as a CSV or Excel file. Download the export again and choose that file.',
    );
  });

  // design_agent c60973: the button says "file", and ze holds PayPal's PDF
  // statement, so a file that is not a CSV or an .xlsx is refused before
  // anything is sent, saying what to bring.
  test('a PDF statement is refused before upload and the line says what to bring', async ({ page }) => {
    const fake = newFake();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await page.locator('[data-test="payments-file"]').setInputFiles({ name: 'Paypal jul-sep.PDF', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.6') });
    await expect(page.locator('[data-test="import-error"]')).toHaveText(
      "PayPal file: choose the CSV or Excel export from PayPal's activity download. A PDF statement cannot be read.",
    );
    expect(fake.requests.filter((r) => r.path === '/invoicing/payments/import')).toHaveLength(0);
    await expect(page.locator('[data-test="import-summary"]')).toHaveCount(0);
  });

  test('Set category writes every selected row, names the count, and clears the selection', async ({ page, isMobile }) => {
    const fake = threeIncoming();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    // Below 640px the bar that holds this trigger is not on the page while
    // nothing is ticked (system_3 #11371), so there is nothing to read here.
    if (!isMobile) {
      await expect(bulk(page)).toContainText('Set category of selected transactions');
      await expect(bulk(page)).toBeDisabled();
    }
    for (const txn of ['TX1', 'TX2', 'TX3']) await page.getByRole('checkbox', { name: `Select ${txn}` }).check();
    await expect(bulk(page)).toContainText(setCategoryText(3));
    await setBulkCategory(page, 'Other');

    // The writes go one after another; wait for the third before reading them.
    await expect.poll(() => fake.requests.filter((r) => r.method === 'PATCH').length).toBe(3);
    const patches = fake.requests.filter((r) => r.method === 'PATCH');
    // In list order, which is newest first (system_3 #10630).
    expect(patches.map((r) => r.path)).toEqual(['/invoicing/payments/13', '/invoicing/payments/11', '/invoicing/payments/10']);
    for (const r of patches) expect(JSON.parse(r.body)).toEqual({ category: 'other' });
    for (const txn of ['TX1', 'TX2', 'TX3']) {
      await expect(categoryOf(page, txn)).toContainText('Other');
      await expect(page.getByRole('checkbox', { name: `Select ${txn}` })).not.toBeChecked();
    }
    if (!isMobile) await expect(bulk(page)).toContainText('Set category of selected transactions');
    await expect(page.locator('[data-test="bulk-error"]')).toHaveCount(0);
  });

  test('a refused row stays selected and is named; the others change', async ({ page }) => {
    const fake = threeIncoming();
    fake.patchFailures = { 11: { status: 409, body: { error: { code: 'payment_on_issued_invoice', message: 'payment is on issued invoice 3; cancel that invoice before changing its category' } } } };
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    for (const txn of ['TX1', 'TX2', 'TX3']) await page.getByRole('checkbox', { name: `Select ${txn}` }).check();
    await setBulkCategory(page, 'Other');

    const alert = page.locator('[data-test="bulk-error"]');
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(alert).toHaveText('1 of 3 kept its category: 20 Jul 2026 €50.00 (on an issued invoice; cancel it first).');
    await expect(page.getByRole('checkbox', { name: 'Select TX2' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Select TX1' })).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Select TX3' })).not.toBeChecked();
    await expect(categoryOf(page, 'TX1')).toContainText('Other');
    await expect(categoryOf(page, 'TX2')).toContainText('Gift');
    await expect(bulk(page)).toContainText(setCategoryText(1));
  });

  test('Create invoice says why it cannot act, and acts once every selected row is Paid work', async ({ page, isMobile }) => {
    const fake = threeIncoming();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    const create = page.locator('[data-test="create-invoice"]');
    const caption = page.locator('[data-test="create-invoice-hint"]');
    // Below 640px nothing of the bar is on the page while nothing is ticked.
    if (!isMobile) await expect(caption).toHaveText('Select transactions to set their category or remove them, or paid-work payments to invoice them.');
    await page.getByRole('checkbox', { name: 'Select TX1' }).check();
    await page.getByRole('checkbox', { name: 'Select TX3' }).check();
    // Not Paid work: held from 640px; below it the invoice row is not drawn
    // and the line stands in its place (§3.173 Decision 50, #12286).
    if (isMobile) await expect(create).toHaveCount(0);
    else await expect(create).toBeDisabled();
    await expect(caption).toHaveText(`2 of the 2 selected are not Paid work. Deselect them to ${isMobile ? 'invoice these' : 'create or generate invoices'}.`);
    await setBulkCategory(page, 'Paid work');
    // The rows that changed leave the selection; select them again.
    await page.getByRole('checkbox', { name: 'Select TX1' }).check();
    await page.getByRole('checkbox', { name: 'Select TX3' }).check();
    await expect(create).toBeEnabled();
    // Below 640px, two or more ticked rows put Create invoice in the pair
    // ("As 1 invoice"); above it, the label names the payments (#11371).
    await expect(create).toHaveText(isMobile ? 'As 1 invoice' : 'Create invoice from 2 payments');
    await expect(caption).toHaveCount(0);
  });

  test('select all acts on the shown rows; a filter change unselects rows it hides', async ({ page, isMobile }) => {
    const fake = threeIncoming();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    const all = selectAll(page);
    await expect(all).not.toBeChecked();
    await page.getByRole('checkbox', { name: 'Select TX1' }).check();
    expect(await all.evaluate((el) => (el as HTMLInputElement).indeterminate), 'some selected: indeterminate').toBe(true);
    await all.check();
    expect(await all.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(false);
    await expect(bulk(page)).toContainText(setCategoryText(3));

    // Filter to Uncategorised: the gift (TX2) leaves the view and the selection.
    await page.locator('[data-test="category-filter"]').click();
    await page.getByRole('option', { name: 'Uncategorised' }).click();
    await expect(page.locator('[data-test="payment-row"]')).toHaveCount(2);
    await expect(bulk(page)).toContainText(setCategoryText(2));
    await expect(all).toBeChecked();
    await all.uncheck();
    // Below 640px nothing of the bar is on the page once nothing is ticked.
    if (!isMobile) await expect(bulk(page)).toContainText('Set category of selected transactions');
  });

  test('on a phone the stacked toolbar buttons wrap instead of overflowing', async ({ page }) => {
    const viewport = page.viewportSize();
    test.skip(!viewport || viewport.width >= 640, 'phone layout only');
    const fake = threeIncoming();
    await mockInvoicing(page, fake);
    await seedTrustedSessionAs(page, 'vinoly');
    await openInvoicing(page);

    await page.getByRole('checkbox', { name: 'Select TX1' }).check();
    const overflow = await page.locator('.payments-panel .ways-in button, .payments-panel .toolbar button').evaluateAll((els) =>
      els.map((el) => ({ text: (el.textContent || '').trim(), over: el.scrollWidth - el.clientWidth })));
    expect(overflow.length).toBeGreaterThan(3);
    for (const b of overflow) expect(b.over, `"${b.text}" overflows by ${b.over}px`).toBeLessThanOrEqual(0);
  });
});


// --- #10438: a PayPal file's outgoing payments, reviewed as work expenses ---

const paypalOutgoing = (n: number, over: Json = {}): Json => ({
  transaction_id: `8HH8888${n}HH8888888`,
  paid_on: `2026-07-2${n}`,
  currency: n === 2 ? 'USD' : 'EUR',
  amount_cents: 2500 * n,
  payee_name: n === 1 ? 'Some Shop' : 'Print Shop',
  note: n === 1 ? 'Leinwand' : '',
  already_imported: false,
  ...over,
});

const importWithOutgoing = (outgoing: Json[]): Fake =>
  newFake({
    importResponses: [{
      status: 200,
      body: {
        summary: { rows_read: 4, imported: 2, duplicates: 0, skipped: 2, withdrawals: 0, skipped_reasons: { outgoing: 2 } },
        expense_candidates: outgoing,
      },
    }],
  });

const paypalCsv = { name: 'activity.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Name,Type\n') };
const ppxReview = (page: Page) => page.locator('[data-test="paypal-expenses-review"]');
const ppxRows = (page: Page) => ppxReview(page).locator('[data-test="expense-row"]');
const ppxConfirms = (fake: Fake) =>
  fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/expenses/import-paypal/confirm');

async function importPayPal(page: Page, fake: Fake): Promise<void> {
  await mockInvoicing(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await openInvoicing(page);
  await page.locator('[data-test="payments-file"]').setInputFiles(paypalCsv);
  await expect(page.locator('[data-test="import-summary"]')).toBeVisible();
}

test.describe('#10438 PayPal import — outgoing payments reviewed as work expenses', () => {
  test('after the import, the outgoing payments are offered unticked; ticked ones are added with their category', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1), paypalOutgoing(2)]);
    await importPayPal(page, fake);

    await expect(ppxReview(page)).toBeVisible();
    await expect(ppxRows(page)).toHaveCount(2);
    await expect(ppxRows(page).nth(0)).toContainText('Some Shop');
    await expect(ppxRows(page).nth(0)).toContainText('€25.00');
    // A foreign-currency purchase keeps its currency.
    await expect(ppxRows(page).nth(1)).toContainText('$50.00');
    for (let i = 0; i < 2; i++) await expect(ppxRows(page).nth(i).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(page.locator('[data-test="paypal-expenses-confirm"]')).toBeDisabled();
    await expect(page.locator('[data-test="paypal-expenses-tick-hint"]')).toBeVisible();

    await ppxRows(page).nth(0).locator('input[type="checkbox"]').check();
    await ppxRows(page).nth(0).locator('[data-test="expense-row-category"]').click();
    await page.getByRole('option', { name: 'materials and supplies' }).click();
    await expect(page.locator('[data-test="paypal-expenses-confirm"]')).toHaveText('Add 1 expense');
    await page.locator('[data-test="paypal-expenses-confirm"]').click();
    await expect(ppxReview(page)).toBeHidden();

    expect(JSON.parse(ppxConfirms(fake)[0].body).rows).toEqual([{
      transaction_id: '8HH88881HH8888888', paid_on: '2026-07-21', currency: 'EUR', amount_cents: 2500,
      payee_name: 'Some Shop', note: 'Leinwand', category: 'materials and supplies',
    }]);
    // The payment line is unchanged; the expenses get their own sentence.
    const summary = page.locator('[data-test="import-summary"]');
    await expect(summary).toContainText('PayPal CSV: read 4 rows: 2 imported, 0 already imported, 2 skipped.');
    await expect(page.locator('[data-test="paypal-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book.');
  });

  test('"Not now" adds nothing and the payments stay imported', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1)]);
    await importPayPal(page, fake);
    await expect(ppxReview(page)).toBeVisible();
    await page.locator('[data-test="paypal-expenses-cancel"]').click();
    await expect(ppxReview(page)).toBeHidden();
    expect(ppxConfirms(fake)).toHaveLength(0);
    await expect(page.locator('[data-test="import-summary"]')).toContainText('2 imported');
    await expect(page.locator('[data-test="paypal-summary-expenses"]')).toHaveCount(0);
  });

  // Design ack c64136, condition 1: nothing on the page reopens a dismissed
  // review, so the lead names the way back, and the way back must work.
  test('after "Not now", importing the same file again offers the same rows, its payments already imported', async ({ page }) => {
    const outgoing = [paypalOutgoing(1), paypalOutgoing(2)];
    const fake = importWithOutgoing(outgoing);
    // The server recomputes the candidates on every import and flags only the
    // stored ones; the dismissed rows were never stored.
    fake.importResponses.push({
      status: 200,
      body: {
        summary: { rows_read: 4, imported: 0, duplicates: 2, skipped: 2, withdrawals: 0, skipped_reasons: { outgoing: 2 } },
        expense_candidates: outgoing,
      },
    });
    await importPayPal(page, fake);
    await expect(ppxReview(page)).toContainText('To add them later, import this file again.');
    await page.locator('[data-test="paypal-expenses-cancel"]').click();
    await expect(ppxReview(page)).toBeHidden();

    await page.locator('[data-test="payments-file"]').setInputFiles(paypalCsv);
    await expect(ppxReview(page)).toBeVisible();
    await expect(ppxRows(page)).toHaveCount(2);
    await expect(ppxRows(page).nth(0)).toContainText('Some Shop');
    await expect(ppxRows(page).nth(1)).toContainText('Print Shop');
    for (let i = 0; i < 2; i++) await expect(ppxRows(page).nth(i).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(page.locator('[data-test="import-summary"]')).toContainText('PayPal CSV: read 4 rows: 0 imported, 2 already imported, 2 skipped.');
    expect(ppxConfirms(fake)).toHaveLength(0);
  });

  // #10432: the page refetches the expenses after the review adds one, so the
  // Book tab shows it without a reload.
  test('an added expense is on the Book tab straight away', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1), paypalOutgoing(2)]);
    await importPayPal(page, fake);
    await ppxRows(page).nth(0).locator('input[type="checkbox"]').check();
    await page.locator('[data-test="paypal-expenses-confirm"]').click();
    await expect(page.locator('[data-test="paypal-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book.');
    const confirmAt = fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/invoicing/expenses/import-paypal/confirm');
    await expect.poll(() => fake.requests.slice(confirmAt + 1).some((r) => r.method === 'GET' && r.path === '/invoicing/expenses')).toBe(true);

    await page.getByRole('tab', { name: 'Book' }).click();
    const rows = page.locator('[data-test="book-row"]');
    await expect(rows.filter({ hasText: 'Leinwand' })).toHaveCount(1);
    // Only the ticked payment became an expense: one expense row (only
    // expense rows carry Receipt), the unticked one is not in the book.
    await expect(page.locator('[data-test="book-panel"] [data-test="book-expense-receipt"]:visible')).toHaveCount(1);
  });

  test('a file whose outgoing payments are all in the book already, or that has none, opens no review', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1, { already_imported: true })]);
    await importPayPal(page, fake);
    await expect(page.locator('[data-test="import-summary"]')).toContainText('2 imported');
    await expect(ppxReview(page)).toHaveCount(0);
    expect(fake.requests.some((r) => r.path === '/invoicing/expense-categories')).toBe(false);
  });

  test('a refused confirm is shown in the dialog, which stays open', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1)]);
    fake.expenseConfirmFailure = { status: 400, body: { error: { code: 'invalid_row', field: 'rows', item: 1, message: 'row 0: category is not one of your expense categories' } } };
    await importPayPal(page, fake);
    await ppxRows(page).nth(0).locator('input[type="checkbox"]').check();
    await page.locator('[data-test="paypal-expenses-confirm"]').click();
    // The refused row named by its payee and day (system_3 #12300 ruling 3).
    await expect(page.locator('[data-test="paypal-expenses-error"]')).toHaveText('Some Shop, 21 Jul 2026: this could not be imported.');
    await expect(ppxReview(page)).toBeVisible();
  });
});

// #10634: the PayPal payment import has no review, so its import line names
// the payments that matched a record ze removed or deleted for good, apart
// from "already imported" (design_agent c66225, c66252). Its expense review
// flags such rows, with no checkbox, as the N26 review does (§3.143
// Decision 6). A zero count is never printed.
test.describe('#10634 PayPal import — removed and deleted rows are named and counted', () => {
  const REMOVED = 'Removed earlier: restore it on Transactions';
  const reimport = (removed: number, deleted: number) => ({
    status: 200,
    body: {
      summary: {
        rows_read: 9, imported: 0, duplicates: 3, skipped: 6, withdrawals: 0,
        skipped_reasons: { fee: 1, currency_conversion: 2, bank_topup: 1, not_completed: 1, outgoing: 1 },
        removed_earlier: removed, deleted_earlier: deleted,
      },
    },
  });

  test('the import line counts removed and deleted payments apart from already imported, and never prints a zero count', async ({ page }) => {
    const fake = newFake({ importResponses: [reimport(1, 1), reimport(0, 2)] });
    await importPayPal(page, fake);
    const line = page.locator('[data-test="import-summary"] .summary__line');
    await expect(line).toHaveText(
      'PayPal CSV: read 9 rows: 0 imported, 1 already imported, 6 skipped · 1 removed earlier: restore it on Transactions · 1 deleted earlier.',
    );
    await expect(page.locator('[data-test="paypal-summary-removed"]')).toHaveText('1 removed earlier: restore it on Transactions');
    await expect(page.locator('[data-test="paypal-summary-deleted"]')).toHaveText('1 deleted earlier');

    await page.locator('[data-test="payments-file"]').setInputFiles(paypalCsv);
    await expect(line).toHaveText('PayPal CSV: read 9 rows: 0 imported, 1 already imported, 6 skipped · 2 deleted earlier.');
    await expect(page.locator('[data-test="paypal-summary-removed"]')).toHaveCount(0);
  });

  test('the expense review flags removed and deleted rows with no checkbox or picker, and the expense sentence counts them', async ({ page }) => {
    const fake = importWithOutgoing([
      paypalOutgoing(1, { already_imported: true, removed: true }),
      paypalOutgoing(2, { already_imported: true, deleted_earlier: true }),
      paypalOutgoing(3),
    ]);
    await importPayPal(page, fake);

    await expect(ppxReview(page)).toBeVisible();
    await expect(ppxRows(page).nth(0).locator('[data-test="expense-row-prior"]')).toHaveText(REMOVED);
    await expect(ppxRows(page).nth(1).locator('[data-test="expense-row-prior"]')).toHaveText('Deleted earlier');
    for (const i of [0, 1]) {
      await expect(ppxRows(page).nth(i).locator('input[type="checkbox"]')).toHaveCount(0);
      await expect(ppxRows(page).nth(i).locator('[data-test="expense-row-category"]')).toHaveCount(0);
      await expect(ppxRows(page).nth(i).locator('[data-test="expense-row-imported"]')).toHaveCount(0);
    }
    await expect(ppxRows(page).nth(2).locator('input[type="checkbox"]')).toHaveCount(1);

    await ppxRows(page).nth(2).locator('input[type="checkbox"]').check();
    await page.locator('[data-test="paypal-expenses-confirm"]').click();
    await expect(ppxReview(page)).toBeHidden();
    expect(JSON.parse(ppxConfirms(fake)[0].body).rows.map((r: Json) => r.transaction_id)).toEqual(['8HH88883HH8888888']);
    await expect(page.locator('[data-test="import-summary"] .summary__line')).toHaveText(
      'PayPal CSV: read 4 rows: 2 imported, 0 already imported, 2 skipped. Money out: 1 expense added to your book · 1 removed earlier: restore it on Transactions · 1 deleted earlier.',
    );
    // The outgoing rows are already in "skipped": counting them on the payment
    // sentence too broke its sum (§3.130; #10634 dogfood, c66307).
    await expect(page.locator('[data-test="paypal-summary-removed"]')).toHaveCount(0);
    await expect(page.locator('[data-test="paypal-summary-expenses-removed"]')).toHaveText('1 removed earlier: restore it on Transactions');
    await expect(page.locator('[data-test="paypal-summary-expenses-deleted"]')).toHaveText('1 deleted earlier');
  });

  // design_agent c66309: after a mixed import, the payment sentence's clauses
  // sum to "read N rows", and the expense sentence's counts equal the flagged
  // expense rows in the response. The live #10634 dogfood shape: before the
  // fix this line read "read 7 rows: … 4 skipped · 2 removed earlier … · 2
  // deleted earlier", 9 accounted of 7.
  test('a mixed re-import: the payment sentence adds up to the rows read, and the expense sentence counts the flagged expenses', async ({ page }) => {
    const outgoing = [
      paypalOutgoing(1, { already_imported: true }),
      paypalOutgoing(2, { already_imported: true, removed: true }),
      paypalOutgoing(3, { already_imported: true, deleted_earlier: true }),
      paypalOutgoing(4),
    ];
    const fake = newFake({
      importResponses: [{
        status: 200,
        body: {
          summary: {
            rows_read: 7, imported: 0, duplicates: 3, skipped: 4, withdrawals: 0,
            skipped_reasons: { outgoing: 4 }, removed_earlier: 1, deleted_earlier: 1,
          },
          expense_candidates: outgoing,
        },
      }],
    });
    await importPayPal(page, fake);
    await ppxRows(page).nth(3).locator('input[type="checkbox"]').check();
    await page.locator('[data-test="paypal-expenses-confirm"]').click();
    await expect(ppxReview(page)).toBeHidden();

    const line = page.locator('[data-test="import-summary"] .summary__line');
    await expect(line).toHaveText(
      'PayPal CSV: read 7 rows: 0 imported, 1 already imported, 4 skipped · 1 removed earlier: restore it on Transactions · 1 deleted earlier. ' +
        'Money out: 1 expense added to your book · 1 removed earlier: restore it on Transactions · 1 deleted earlier.',
    );
    // The payment sentence adds up: imported + already + skipped + removed + deleted = rows read.
    const text = (await line.innerText()).replace(/\s+/g, ' ');
    const m = text.match(/read (\d+) rows: (\d+) imported, (\d+) already imported, (\d+) skipped(?: · (\d+) removed earlier: restore it on Transactions)?(?: · (\d+) deleted earlier)?\./);
    expect(m, text).not.toBeNull();
    const [read, imported, already, skipped, removed, deleted] = m!.slice(1).map((v) => Number(v || 0));
    expect(read, text).toBe(imported + already + skipped + removed + deleted);
    // The expense sentence's counts are the response's flagged expense rows.
    await expect(page.locator('[data-test="paypal-summary-expenses-removed"]')).toHaveText(
      `${outgoing.filter((r) => r.removed).length} removed earlier: restore it on Transactions`,
    );
    await expect(page.locator('[data-test="paypal-summary-expenses-deleted"]')).toHaveText(
      `${outgoing.filter((r) => r.deleted_earlier).length} deleted earlier`,
    );
  });

  test('a file whose only outgoing payment was removed opens no review, and the line still names it', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1, { already_imported: true, removed: true })]);
    await importPayPal(page, fake);
    await expect(ppxReview(page)).toHaveCount(0);
    await expect(page.locator('[data-test="import-summary"] .summary__line')).toHaveText(
      'PayPal CSV: read 4 rows: 2 imported, 0 already imported, 2 skipped. Money out: 1 removed earlier: restore it on Transactions.',
    );
  });
});

// system_3 #11671 (A4 of #11632; §3.166, cited as #11629): the PayPal expense
// review asks before an exit throws away a tick; `done` with nothing added is
// emitted on every close, a discard included.
test.describe('#11671 the PayPal expense review asks before an exit throws away a tick', () => {
  const ask = (page: Page) => page.locator('[data-test="unsent-ask"]');

  test('untouched, Not now closes at once', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1), paypalOutgoing(2)]);
    await importPayPal(page, fake);
    await expect(ppxReview(page)).toBeVisible();
    await page.locator('[data-test="paypal-expenses-cancel"]').click();
    await expect(ppxReview(page)).toHaveCount(0);
    expect(ppxConfirms(fake)).toEqual([]);
  });

  test('a tick asks on Not now and Back; Keep editing keeps it; Discard closes with nothing added', async ({ page }) => {
    const fake = importWithOutgoing([paypalOutgoing(1), paypalOutgoing(2)]);
    await importPayPal(page, fake);
    await expect(ppxReview(page)).toBeVisible();
    await ppxRows(page).nth(0).locator('input[type="checkbox"]').check();
    await page.locator('[data-test="paypal-expenses-cancel"]').click();
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await expect(ppxRows(page).nth(0).locator('input[type="checkbox"]')).toBeChecked();
    await page.goBack();
    await expect(ask(page)).toBeVisible();
    await page.waitForTimeout(700); // "Discard changes" waits 600 ms from when it shows (system_3 #12313).
    await page.locator('[data-test="unsent-discard"]').click();
    await expect(ppxReview(page)).toHaveCount(0);
    expect(ppxConfirms(fake)).toEqual([]);
  });
});

// system_3 #12271 ruling 3: a row whose transaction id is in the book with
// another amount, currency or date is named, and the stored row is kept. The
// server lists the ids under `differing` and counts each as already imported.
test.describe('#12271 PayPal import — a row that differs from the book is named', () => {
  const withDiffering = (differing: string[]) => ({
    status: 200,
    body: {
      summary: {
        rows_read: 6, imported: 1, duplicates: 5, skipped: 0, withdrawals: 0, skipped_reasons: {},
        removed_earlier: 0, deleted_earlier: 0, differing,
      },
    },
  });

  test('one id, up to three, and "and N more" past three; none says nothing', async ({ page }) => {
    const ids = ['PPC3EUR00001', 'PPC3EUR00002', 'PPC3EUR00003', 'PPC3EUR00004', 'PPC3EUR00005'];
    const fake = newFake({
      importResponses: [withDiffering(ids.slice(0, 1)), withDiffering(ids.slice(0, 3)), withDiffering(ids), withDiffering([])],
    });
    await importPayPal(page, fake);
    const line = page.locator('[data-test="import-summary"] .summary__line');
    const differing = page.locator('[data-test="paypal-summary-differing"]');
    await expect(line).toHaveText(
      'PayPal CSV: read 6 rows: 1 imported, 5 already imported, 0 skipped. ' +
        '1 row differs from what is in your book and was not changed: PPC3EUR00001.',
    );

    await page.locator('[data-test="payments-file"]').setInputFiles(paypalCsv);
    await expect(differing).toHaveText(
      '3 rows differ from what is in your book and were not changed: PPC3EUR00001, PPC3EUR00002, PPC3EUR00003.',
    );

    await page.locator('[data-test="payments-file"]').setInputFiles(paypalCsv);
    await expect(differing).toHaveText(
      '5 rows differ from what is in your book and were not changed: PPC3EUR00001, PPC3EUR00002, PPC3EUR00003 and 2 more.',
    );

    await page.locator('[data-test="payments-file"]').setInputFiles(paypalCsv);
    await expect(line).toHaveText('PayPal CSV: read 6 rows: 1 imported, 5 already imported, 0 skipped.');
    await expect(differing).toHaveCount(0);
  });
});
