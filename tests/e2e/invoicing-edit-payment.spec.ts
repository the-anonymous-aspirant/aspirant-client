import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { pastDeaf, pressTwice } from './helpers/armedPress';
import { openWaysIn } from './helpers/waysIn';

/** Edit a payment in its hand-entry dialog (system_3 #10694, design §3.143
 *  Decision 5): a hand-entered row changes in full, an imported one keeps
 *  what the bank recorded, a draft's line names it and locks its category,
 *  an issued one only reads; History lists the row's events newest first;
 *  Remove arms first and states its side effect. Invented records only;
 *  every call is answered by an in-memory fake, behind a catch-all 404. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  events: Json[];
  removeFailure?: { status: number; body: Json };
  requests: Array<{ method: string; path: string; body: string }>;
}

const pay = (over: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: '', note: '',
  client_id: null, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, created_at: '2026-10-01T09:00:00Z', ...over,
});

const newFake = (): Fake => ({
  payments: [
    pay({ id: 1, transaction_id: 'M-hand', source: 'manual', entry: 'manual', method: 'bank_transfer', reference: 'RE-17', paid_on: '2026-10-20T00:00:00Z', sender_name: 'Galerie Nord', note: 'Mural', category: 'paid_work', client_id: 1, gross_cents: 35000 }),
    pay({ id: 2, transaction_id: 'N26-imp', source: 'n26', entry: 'import', paid_on: '2026-10-18T00:00:00Z', sender_name: 'Mara Esempio', reference: 'N26-REF-9', note: 'Portrait', category: 'uncategorised', gross_cents: 45000 }),
    pay({ id: 3, transaction_id: 'PP-draft', source: 'paypal', entry: 'import', paid_on: '2026-10-16T00:00:00Z', sender_name: 'Atelier Ost', sender_email: 'ost@example.test', note: 'Poster', category: 'paid_work', client_id: 1, gross_cents: 12000, on_invoice: true, invoice: { id: 12, status: 'draft', invoice_number: null } }),
    pay({ id: 4, transaction_id: 'PP-issued', source: 'paypal', entry: 'import', paid_on: '2026-10-14T00:00:00Z', sender_name: 'Studio Süd', note: 'Logo', category: 'paid_work', client_id: 1, gross_cents: 80000, on_invoice: true, on_issued_invoice: true, invoice: { id: 7, status: 'issued', invoice_number: '2026-014' } }),
  ],
  events: [
    { id: 11, created_at: '2026-11-10T10:00:00Z', action: 'import', entity_type: 'payment', entity_id: 2, details: '{"source":"n26"}' },
    { id: 12, created_at: '2026-11-12T09:30:00Z', action: 'categorise', entity_type: 'payment', entity_id: 2, details: '{"before":{"category":"uncategorised"},"after":{"category":"gift"}}' },
    { id: 13, created_at: '2026-11-12T11:00:00Z', action: 'categorise', entity_type: 'payment', entity_id: 2, details: '{"before":{"category":"gift"},"after":{"category":"uncategorised"}}' },
  ],
  requests: [],
});

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '' });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 15 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2' }, { id: 2, name: 'Mara Esempio', address: 'Weg 3' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments.filter((p) => !p.removed_at) });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/audit-events') {
      const id = Number(url.searchParams.get('entity_id'));
      const events = fake.events.filter((e) => e.entity_type === url.searchParams.get('entity_type') && e.entity_id === id);
      return json(route, 200, { events: [...events].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)) });
    }
    let m = path.match(/^\/invoicing\/payments\/(\d+)$/);
    if (m && method === 'PATCH') {
      const p = fake.payments.find((x) => x.id === Number(m![1]))!;
      Object.assign(p, JSON.parse(req.postData() || '{}'));
      return json(route, 200, { payment: p });
    }
    m = path.match(/^\/invoicing\/payments\/(\d+)\/remove$/);
    if (m && method === 'POST') {
      if (fake.removeFailure) return json(route, fake.removeFailure.status, fake.removeFailure.body);
      fake.payments.find((x) => x.id === Number(m![1]))!.removed_at = '2026-11-12T12:00:00Z';
      return json(route, 200, { removed: 1 });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake): Promise<void> {
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payment-row"]').first()).toBeVisible();
}

const narrowOf = (page: Page) => page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);

// Desktop opens through the row's Edit; a phone through the card's body.
async function openEdit(page: Page, txn: string, title = 'Edit payment') {
  const row = page.locator(`[data-test="payment-row"][data-txn="${txn}"]`);
  if (await narrowOf(page)) await row.locator('[data-test="row-who"]').click();
  else await row.locator('[data-test="payment-edit"]').click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

const patches = (fake: Fake) => fake.requests.filter((r) => r.method === 'PATCH').map((r) => ({ path: r.path, body: JSON.parse(r.body) }));

test.describe('#10694 Edit a payment', () => {
  test('#12311 a payment of €19.50 opens with "19,50", and Save with nothing changed sends nothing', async ({ page }) => {
    const fake = newFake();
    fake.payments[0].gross_cents = 1950;
    await open(page, fake);
    const dialog = await openEdit(page, 'M-hand');
    await expect(dialog.locator('[data-test="manual-amount"]')).toHaveValue('19,50');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([]);
  });

  test('a hand-entered payment changes in full, and Save sends only what changed', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'M-hand');
    await expect(dialog.locator('[data-test="manual-date"]')).toHaveValue('2026-10-20');
    // Two decimals and a comma, as a bank prints it (system_3 #12311 ruling 5).
    await expect(dialog.locator('[data-test="manual-amount"]')).toHaveValue('350,00');
    await expect(dialog.locator('[data-test="edit-facts"]')).toHaveCount(0);
    await dialog.locator('[data-test="manual-amount"]').fill('360,50');
    await dialog.locator('[data-test="manual-note"]').fill('Mural, east wall');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([{ path: '/invoicing/payments/1', body: { gross_cents: 36050, note: 'Mural, east wall' } }]);
  });

  // design_agent c66539 (call 1): "Paid by" keeps §3.142 in edit mode.
  test('editing a hand payment to a new name says Save adds it, and Save sends new_client_name', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'M-hand');
    await dialog.locator('[data-test="manual-payer"]').fill('Studio Neu');
    await expect(dialog.locator('[data-test="manual-payer-line"]')).toHaveText('Not in your client book yet: Save adds it.');
    await dialog.locator('[data-test="manual-payer-line"]').click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([{ path: '/invoicing/payments/1', body: { sender_name: 'Studio Neu', new_client_name: 'Studio Neu' } }]);
  });

  test('editing a hand payment to a name close to a client stops Save with the Use / Add choice', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'M-hand');
    await dialog.locator('[data-test="manual-payer"]').fill('Mara E.');
    await expect(dialog.locator('[data-test="manual-payer-line"]')).toHaveText('Close to a client in your book:');
    await expect(dialog.locator('[data-test="manual-payer-add-new"]')).toHaveText('Add “Mara E.” as a new client');
    // The suggestion list covers the footer on a phone, as for a real user;
    // leaving the field closes it.
    await dialog.locator('[data-test="manual-payer-line"]').click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog.locator('[data-test="manual-payer-error"]')).toHaveText('Choose a client from your book, or add “Mara E.” as a new client.');
    expect(patches(fake)).toEqual([]);
    await dialog.locator('[data-test="manual-payer-use-2"]').click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([{ path: '/invoicing/payments/1', body: { sender_name: 'Mara Esempio', client_id: 2 } }]);
  });

  test('an imported payment shows the bank\'s facts as text; only category, what for and client change', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'N26-imp');
    await expect(dialog.locator('[data-test="edit-imported-lead"]')).toHaveText(
      "These details came from N26 and can't be changed. If they were read wrong, remove this payment and enter it by hand.",
    );
    const facts = dialog.locator('[data-test="edit-facts"]');
    await expect(facts).toContainText('18 Oct 2026');
    await expect(facts).toContainText('€450.00');
    await expect(facts).toContainText('Paid by (from the bank)');
    await expect(facts).toContainText('Mara Esempio');
    await expect(facts).toContainText('N26-REF-9');
    // Nothing the bank recorded is an input.
    await expect(dialog.locator('[data-test="manual-date"], [data-test="manual-amount"], [data-test="manual-payer"]')).toHaveCount(0);
    await dialog.locator('[data-test="edit-category"]').click();
    await page.getByRole('option', { name: 'Gift', exact: true }).click();
    await dialog.locator('[data-test="edit-client"]').click();
    await page.getByRole('option', { name: 'Mara Esempio', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([{ path: '/invoicing/payments/2', body: { category: 'gift', client_id: 2 } }]);
  });

  // §3.149 (system_3 #10750): the Client select is searchable, because zir
  // client book grows. (a) typing part of a name narrows to it and Enter picks;
  // (b) a word that matches nothing shows the line and changes nothing.
  test('(a) the Client select narrows as ze types, and Enter picks the match', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'N26-imp');
    await dialog.locator('[data-test="edit-client"]').click();
    const field = page.locator('.select__search-input:visible');
    if (!(await narrowOf(page))) await expect(field).toBeFocused();
    await field.fill('mara');
    await expect(page.getByRole('option')).toHaveText(['Mara Esempio']);
    await field.press('Enter');
    await expect(dialog.locator('[data-test="edit-client"]')).toContainText('Mara Esempio');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([{ path: '/invoicing/payments/2', body: { client_id: 2 } }]);
  });

  test('(b) a word that matches no client shows the no-match line and leaves the client unchanged', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'N26-imp');
    const clientText = () => dialog.locator('[data-test="edit-client"]').evaluate((el) => (el.textContent || '').replace(/\s+/g, ' ').trim());
    const before = await clientText();
    expect(before).toContain('No client');
    await dialog.locator('[data-test="edit-client"]').click();
    const field = page.locator('.select__search-input:visible');
    await field.fill('zebra');
    await expect(page.locator('.select__empty--nomatch:visible')).toHaveText('No match for "zebra"');
    await expect(page.getByRole('option')).toHaveCount(0);
    await field.press('Enter');
    await expect(page.locator('.select__empty--nomatch:visible')).toBeVisible();
    // A press elsewhere in the dialog closes the list and keeps the dialog.
    // (Escape inside a modal also dismisses the modal today; that is a
    // design-system defect filed on its own.)
    await dialog.getByRole('heading', { name: 'Edit payment' }).click();
    await expect(page.locator('.select__search-input:visible')).toHaveCount(0);
    expect(await clientText()).toBe(before);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([]);
  });

  test('a payment on a draft names the draft, reads its category as text, and Remove says it comes off the draft', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'PP-draft');
    await expect(dialog.locator('[data-test="edit-draft-line"]')).toHaveText(
      'On draft invoice D-12. The draft keeps the amount and description it was made with: change them there too.',
    );
    // Its Category is text, with the rule under it: no select offers what
    // the server refuses (system_3 #12317 review point 2).
    await expect(dialog.locator('[data-test="edit-category"]')).toHaveCount(0);
    await expect(dialog.locator('[data-test="edit-category-text"]')).toHaveText(/Category\s*Paid work/);
    await expect(dialog.locator('[data-test="edit-category-rule"]')).toHaveText(
      'A payment on an invoice keeps its category. To change it, take it off its draft or delete the draft; an issued invoice has to be cancelled.',
    );
    const remove = dialog.locator('[data-test="edit-remove"]');
    await expect(remove).toHaveText('Remove');
    await remove.click();
    await expect(remove).toHaveText('Remove this payment');
    await expect(dialog.locator('[data-test="edit-remove-effect"]')).toHaveText('It is also taken off draft D-12. Restore puts it back.');
    expect(fake.requests.some((r) => r.path.endsWith('/remove'))).toBe(false);
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await remove.click();
    await expect(dialog).toBeHidden();
    expect(fake.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/invoicing/payments/3/remove']);
    await expect(page.locator('[data-test="payment-row"][data-txn="PP-draft"]')).toHaveCount(0);
  });

  test('a payment on an issued invoice only reads, with only Close', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    // Its door says it opens, not edits; a draft's payment keeps "Edit", and
    // the dialog is "Payment" (system_3 #12308 row 3, §3.173 Decision 51).
    const issuedRow = page.locator('[data-test="payment-row"][data-txn="PP-issued"]');
    const draftRow = page.locator('[data-test="payment-row"][data-txn="PP-draft"]');
    if (await narrowOf(page)) {
      await expect(issuedRow.locator('[data-test="card-door"]')).toHaveText('Open');
      await expect(issuedRow.locator('[data-test="card-body"]')).toHaveAccessibleName(/^Open payment for /);
      await expect(draftRow.locator('[data-test="card-door"]')).toHaveText('Edit');
      await expect(draftRow.locator('[data-test="card-body"]')).toHaveAccessibleName(/^Edit payment for /);
    } else {
      await expect(issuedRow.locator('[data-test="payment-edit"]')).toHaveText('Open');
      await expect(draftRow.locator('[data-test="payment-edit"]')).toHaveText('Edit');
    }
    const dialog = await openEdit(page, 'PP-issued', 'Payment');
    // A PayPal payment's name came from PayPal (row 4, review point 5).
    await expect(dialog.locator('[data-test="edit-facts"]')).toContainText('Paid by (from PayPal)');
    await expect(dialog.locator('[data-test="edit-issued-line"]')).toHaveText(
      'On issued invoice 2026-014. Cancel that invoice to change or remove this payment.',
    );
    await expect(dialog.locator('[data-test="edit-facts"]')).toContainText('Studio Süd');
    await expect(dialog.locator('input, textarea, [data-test="edit-category"], [data-test="edit-client"]')).toHaveCount(0);
    await expect(dialog.locator('[data-test="edit-remove"], [data-test="manual-save"]')).toHaveCount(0);
    await dialog.locator('[data-test="edit-close"]').click();
    await expect(dialog).toBeHidden();
    expect(patches(fake)).toEqual([]);
  });

  test('History lists the row\'s events newest first', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'N26-imp');
    const history = dialog.locator('[data-test="edit-history"]');
    await expect(history).not.toHaveAttribute('open', '');
    await history.locator('summary').click();
    await expect(history.locator('[data-test="edit-history-line"]')).toHaveText([
      /^12 Nov 2026 · Category: Gift → Uncategorised$/,
      /^12 Nov 2026 · Category: Uncategorised → Gift$/,
      /^10 Nov 2026 · Imported$/,
    ]);
  });

  test('a remove the server refuses is shown in the dialog, and the row stays', async ({ page }) => {
    const fake = newFake();
    fake.removeFailure = { status: 409, body: { error: { code: 'payment_on_invoice', message: 'payment is on issued invoice 2026-014; cancel it first' } } };
    await open(page, fake);
    const dialog = await openEdit(page, 'M-hand');
    await dialog.locator('[data-test="edit-remove"]').click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await dialog.locator('[data-test="edit-remove"]').click();
    // A payment the page showed as free is on an invoice: the page is stale
    // (system_3 #12300, c77188 group 7).
    await expect(dialog.locator('[data-test="manual-error"]')).toHaveText('This was changed since the page loaded. Reload the page to see it as it is now.');
    await expect(dialog).toBeVisible();
  });

  test('on a phone a card\'s body opens its dialog; its checkbox does not', async ({ page }) => {
    const viewport = page.viewportSize();
    test.skip(!viewport || viewport.width > 640, 'phone layout only');
    const fake = newFake();
    await open(page, fake);
    const card = page.locator('.payment-card[data-txn="M-hand"]');
    await card.locator('[data-test="payment-select"]').click();
    await expect(page.getByRole('dialog', { name: 'Edit payment' })).toHaveCount(0);
    await card.locator('[data-test="row-who"]').click();
    await expect(page.getByRole('dialog', { name: 'Edit payment' })).toBeVisible();
  });

  test('a new payment by hand still opens as before', async ({ page }) => {
    await open(page, newFake());
    await openWaysIn(page);
    await page.locator('[data-test="manual-new"]').click();
    const dialog = page.getByRole('dialog', { name: 'Enter payment by hand' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save payment' })).toBeVisible();
    await expect(dialog.locator('[data-test="edit-history"], [data-test="edit-remove"], [data-test="edit-category"]')).toHaveCount(0);
  });
});

// system_3 #12305 ruling 2 (and its review): what the armed Remove also
// does is one line. From 641px it is full width above the footer's buttons,
// which keep one row; on a phone it is under the armed button. A refusal
// stands above it.
async function boxOf(locator: import('@playwright/test').Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('no box');
  return b;
}

for (const size of [
  { width: 1440, height: 900 },
  { width: 768, height: 900 },
]) {
  test(`#12305 at ${size.width}: the armed Remove's line is above the buttons, and Cancel and Save changes share a row`, async ({ page }) => {
    await page.setViewportSize(size);
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'PP-draft');
    const remove = dialog.locator('[data-test="edit-remove"]');
    await remove.click();
    const line = dialog.locator('[data-test="edit-remove-effect"]');
    await expect(line).toHaveText('It is also taken off draft D-12. Restore puts it back.');
    await expect(line).toHaveCount(1);
    const lineBox = await boxOf(line);
    const cancel = await boxOf(dialog.locator('[data-test="manual-cancel"]'));
    const save = await boxOf(dialog.locator('[data-test="manual-save"]'));
    const armed = await boxOf(remove);
    expect(Math.abs(cancel.y - save.y)).toBeLessThan(1);
    expect(Math.abs(armed.y - save.y)).toBeLessThan(1);
    for (const b of [cancel, save, armed]) expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(b.y);
    // Full width: the line's box spans the footer, from the armed button's
    // left edge to the Save button's right edge.
    expect(lineBox.x).toBeLessThanOrEqual(armed.x + 1);
    expect(lineBox.x + lineBox.width).toBeGreaterThanOrEqual(save.x + save.width - 1);
  });
}

test('#12305 at 390: the armed Remove\'s line is under the armed button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fake = newFake();
  await open(page, fake);
  const dialog = await openEdit(page, 'PP-draft');
  const remove = dialog.locator('[data-test="edit-remove"]');
  await remove.click();
  const line = dialog.locator('[data-test="edit-remove-effect"]');
  await expect(line).toBeVisible();
  const lineBox = await boxOf(line);
  const armed = await boxOf(remove);
  const save = await boxOf(dialog.locator('[data-test="manual-save"]'));
  expect(lineBox.y).toBeGreaterThanOrEqual(armed.y + armed.height);
  expect(lineBox.y - (armed.y + armed.height)).toBeLessThan(16);
  expect(save.y).toBeLessThan(armed.y);
});

test('#12305 at 1440: a refusal stands above the armed Remove\'s line', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fake = newFake();
  fake.removeFailure = { status: 500, body: { error: { code: 'internal_error', message: 'boom' } } };
  await open(page, fake);
  const dialog = await openEdit(page, 'PP-draft');
  const remove = dialog.locator('[data-test="edit-remove"]');
  await remove.click();
  await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
  await remove.click();
  const refusal = dialog.locator('[data-test="manual-error"]');
  await expect(refusal).toBeVisible();
  await remove.click();
  const line = dialog.locator('[data-test="edit-remove-effect"]');
  await expect(line).toBeVisible();
  await expect(refusal).toBeVisible();
  const r = await boxOf(refusal);
  const l = await boxOf(line);
  expect(r.y + r.height).toBeLessThanOrEqual(l.y);
});

// system_3 #12313 (§3.173 Decision 6): a double tap, two real presses at one
// point 120 ms apart, arms the button and does nothing more; it stays armed
// with its line, and a press after 600 ms acts.
for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`#12313 at ${size.width}: a double tap on a payment's Remove arms it and removes nothing`, async ({ page }) => {
    await page.setViewportSize(size);
    const fake = newFake();
    await open(page, fake);
    const dialog = await openEdit(page, 'PP-draft');
    const remove = dialog.locator('[data-test="edit-remove"]');
    expect(await pressTwice(page, remove)).toBeLessThan(600);
    await page.waitForTimeout(300);
    expect(fake.requests.some((r) => r.path.endsWith('/remove'))).toBe(false);
    await expect(remove).toHaveText('Remove this payment');
    await expect(dialog.locator('[data-test="edit-remove-effect"]')).toHaveText('It is also taken off draft D-12. Restore puts it back.');
    await pastDeaf(page);
    await remove.click();
    await expect(dialog).toBeHidden();
    expect(fake.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/invoicing/payments/3/remove']);
  });
}

// system_3 #12411-B3 (#14380), ruling 6: the dialog reads the fee the
// provider took as a positive amount, whichever sign the file stored it with.
test.describe('#14380 the Fee in a payment dialog reads as a positive amount', () => {
  // The row by its label, not a hook of this build, so the run on the code
  // before it fails on the amount.
  const feeRow = (dialog: Locator) => dialog.locator('[data-test="edit-facts"] > div').filter({ has: dialog.page().locator('dt', { hasText: /^Fee$/ }) });
  const withFees = (): Fake => {
    const fake = newFake();
    fake.payments.find((p) => p.transaction_id === 'PP-draft')!.fee_cents = -349;
    fake.payments.find((p) => p.transaction_id === 'N26-imp')!.fee_cents = -150;
    return fake;
  };

  test('a PayPal payment stored with -349 reads "Fee €3.49"', async ({ page }) => {
    await open(page, withFees());
    const dialog = await openEdit(page, 'PP-draft');
    await expect(feeRow(dialog)).toHaveCount(1);
    await expect(feeRow(dialog).locator('dd')).toHaveText('€3.49');
    await expect(dialog.locator('[data-test="edit-facts"]')).not.toContainText('-€');
    await expect(dialog.locator('[data-test="edit-facts"]')).not.toContainText('−€');
  });

  test('an N26 payment stored with -150 reads "Fee €1.50"', async ({ page }) => {
    await open(page, withFees());
    const dialog = await openEdit(page, 'N26-imp');
    await expect(feeRow(dialog).locator('dd')).toHaveText('€1.50');
  });

  test('a guard: a payment with no fee has no Fee row', async ({ page }) => {
    await open(page, withFees());
    const dialog = await openEdit(page, 'PP-issued', 'Payment');
    await expect(dialog.locator('[data-test="edit-facts"]')).toBeVisible();
    await expect(feeRow(dialog)).toHaveCount(0);
    await expect(dialog.locator('[data-test="edit-facts"]')).not.toContainText('Fee');
  });

  test.describe('§3.90 captures', () => {
    test.skip(!process.env.EVIDENCE_DIR, 'evidence only');
    test.skip(({ isMobile }) => isMobile, 'the widths are set here');
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark'] as const) {
        test(`the dialog of a PayPal payment with a fee at ${width}, ${theme}`, async ({ page }) => {
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme });
          await page.setViewportSize({ width, height: 900 });
          await open(page, withFees());
          const dialog = await openEdit(page, 'PP-draft');
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${process.env.EVIDENCE_DIR}/edit-fee-${width}-${theme}.png`, animations: 'disabled' });
          await expect(dialog).toBeVisible();
        });
      }
    }
  });
});
