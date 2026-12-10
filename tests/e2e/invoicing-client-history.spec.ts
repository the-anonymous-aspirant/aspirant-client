import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app (system_3 #12325 ruling 2): Edit client gains the History
 *  fold of the payment and expense dialogs. What a line may show is
 *  security's answer to ruling 3 (c87799): a change of name as values; every
 *  other field by its name only, with no value anywhere in the fold's markup;
 *  the IBAN as "IBAN changed". The fake records a client's audit rows as
 *  aspirant-server does (invoicing_client_audit.go): the whole client before
 *  and after, less its IBAN, with `iban_changed` beside them. Every name,
 *  address and number is invented; the IBAN is the published example.
 *  Catch-all /api/ → 404 first. */

type Json = Record<string, any>;

const IBAN = 'DE89370400440532013000';
const IBAN_GROUPED = 'DE89 3704 0044 0532 0130 00';

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

interface Fake {
  clients: Json[];
  events: Json[];
  requests: { method: string; path: string; query: string }[];
  failHistory: boolean;
}

const client = (over: Json = {}): Json => ({
  id: 1, name: 'Mara Esempio', address: 'Erfundene Str. 1', email: '', paypal_email: '', iban: '', notes: '', phone: '',
  instagram_url: '', telegram_url: '', created_at: '2026-11-01T08:00:00Z', updated_at: '2026-11-01T08:00:00Z', ...over,
});
const noIban = (c: Json): Json => ({ ...c, iban: '' });

function newFake(over: Partial<Fake> = {}): Fake {
  const c = client();
  return {
    clients: [c],
    events: [{ id: 1, action: 'create', entity_type: 'client', entity_id: 1, created_at: '2026-11-01T08:00:00Z', details: { after: noIban(c), iban_changed: false } }],
    requests: [],
    failHistory: false,
    ...over,
  };
}

async function open(page: Page, fake: Fake): Promise<void> {
  let day = 22;
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, query: url.search });
    if (path === '/invoicing/profile' && method === 'GET') {
      return json(route, 200, { saved: true, has_logo: false, profile: { full_name: 'F', address: 'A', steuernummer: '1', email: '', phone: '', instagram_url: '', telegram_url: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    }
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payments') return json(route, 200, { payments: [] });
    if (path === '/invoicing/invoices') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/audit-events' && method === 'GET') {
      if (fake.failHistory) return json(route, 500, { error: { code: 'internal', message: 'Error reading the history' } });
      const id = Number(url.searchParams.get('entity_id'));
      const type = url.searchParams.get('entity_type');
      return json(route, 200, { events: fake.events.filter((e) => e.entity_type === type && e.entity_id === id) });
    }
    if (/^\/invoicing\/clients\/\d+$/.test(path) && method === 'PUT') {
      const body = JSON.parse(req.postData() || '{}');
      const id = Number(path.split('/').pop());
      const i = fake.clients.findIndex((c) => c.id === id);
      const before = fake.clients[i];
      day += 1;
      const at = `2026-11-${day}T09:30:00Z`;
      const after = { ...before, ...body, iban: 'iban' in body ? String(body.iban).replace(/\s+/g, '').toUpperCase() : before.iban, updated_at: at };
      fake.clients[i] = after;
      fake.events.push({ id: fake.events.length + 1, action: 'update', entity_type: 'client', entity_id: id, created_at: at, details: { before: noIban(before), after: noIban(after), iban_changed: before.iban !== after.iban } });
      return json(route, 200, { client: after });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Clients' }).click();
}

// The row's Edit on desktop; below 640px a tap on the card (§3.159 Decision 3).
async function openClientEdit(page: Page, id: number): Promise<void> {
  const row = page.locator(`[data-test="client-row"][data-client-id="${id}"]`);
  await expect(row).toBeVisible();
  const button = row.locator(`[data-test="client-edit-${id}"]`);
  if (await button.count()) await button.click();
  else await row.locator('strong').first().click();
  await expect(page.locator('[data-test="client-form"]')).toBeVisible();
}

const form = (page: Page) => page.locator('[data-test="client-form"]');
const fold = (page: Page) => page.locator('[data-test="client-history"]');
const lines = (page: Page) => page.locator('[data-test="client-history-line"]');

async function openFold(page: Page): Promise<void> {
  await fold(page).locator('[data-test="client-history-summary"]').click();
  await expect(fold(page)).toHaveJSProperty('open', true);
}

async function saveAndReopen(page: Page, id: number): Promise<void> {
  await page.locator('[data-test="client-save"]').click();
  await expect(form(page)).toBeHidden();
  await openClientEdit(page, id);
}

// No value may reach the fold's markup: not as text, nor in an attribute.
async function foldHasNone(page: Page, values: string[]): Promise<void> {
  const html = await fold(page).evaluate((el) => el.innerHTML);
  for (const v of values) expect(html, `the fold's markup holds no "${v}"`).not.toContain(v);
}

test.describe('#12325 Edit client: History', () => {
  test('the fold is last in the form, closed, and reads the client\'s own events', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openClientEdit(page, 1);
    await expect(fold(page)).toHaveJSProperty('open', false);
    expect(await form(page).evaluate((f) => f.lastElementChild?.getAttribute('data-test'))).toBe('client-history');
    await openFold(page);
    await expect(lines(page)).toHaveText(['1 Nov 2026 · Created']);
    const read = fake.requests.filter((r) => r.path === '/invoicing/audit-events');
    expect(read.length).toBeGreaterThan(0);
    expect(new URLSearchParams(read[read.length - 1].query).get('entity_type')).toBe('client');
    expect(new URLSearchParams(read[read.length - 1].query).get('entity_id')).toBe('1');
  });

  test('a changed postal address reads "Postal address changed", newest first, and neither address is in the fold', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openClientEdit(page, 1);
    await form(page).locator('[data-test="client-address-input"]').fill('Neue Gasse 7');
    await saveAndReopen(page, 1);
    await openFold(page);
    await expect(lines(page)).toHaveText(['23 Nov 2026 · Postal address changed', '1 Nov 2026 · Created']);
    await foldHasNone(page, ['Erfundene', 'Neue Gasse']);
  });

  test('a name shows both values; the phone and the IBAN are named in one line, with no digits', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openClientEdit(page, 1);
    await form(page).locator('[data-test="client-name-input"]').fill('Mara Esempio-Rossi');
    await form(page).locator('[data-test="client-phone-input"]').fill('+49 30 1234567');
    await form(page).locator('[data-test="client-iban-input"]').fill(IBAN_GROUPED);
    await saveAndReopen(page, 1);
    await openFold(page);
    await expect(lines(page).first()).toHaveText('23 Nov 2026 · Name: Mara Esempio → Mara Esempio-Rossi; Phone, IBAN changed');
    await foldHasNone(page, ['1234567', '3704', 'DE89', IBAN]);
  });

  test('every other field changed at once is one line, and no value of any reaches the fold', async ({ page }) => {
    const was = client();
    const now = client({
      address: 'Hofweg 99', email: 'mara@example.test', paypal_email: 'pay.mara@example.test', phone: '+49 40 7654321',
      notes: 'Prefers mornings', instagram_url: 'https://instagram.com/mara.invented', telegram_url: 'https://t.me/mara_invented',
    });
    const fake = newFake();
    fake.events.push({ id: 2, action: 'update', entity_type: 'client', entity_id: 1, created_at: '2026-11-20T10:00:00Z', details: { before: was, after: now, iban_changed: true, via: 'edit' } });
    fake.clients = [now];
    await open(page, fake);
    await openClientEdit(page, 1);
    await openFold(page);
    await expect(lines(page).first()).toHaveText('20 Nov 2026 · Postal address, email, PayPal email, phone, notes, Instagram, Telegram, IBAN changed');
    await foldHasNone(page, ['Erfundene', 'Hofweg', 'mara@', 'pay.mara', '7654321', 'mornings', 'mara.invented', 'mara_invented']);
  });

  test('a save that changed nothing says so, and a failed read is said in the fold', async ({ page }) => {
    const fake = newFake();
    fake.events.push({ id: 2, action: 'update', entity_type: 'client', entity_id: 1, created_at: '2026-11-21T10:00:00Z', details: { before: client(), after: client(), iban_changed: false } });
    await open(page, fake);
    await openClientEdit(page, 1);
    await openFold(page);
    await expect(lines(page).first()).toHaveText('21 Nov 2026 · Saved with no change');
    await page.locator('[data-test="client-cancel"]').click();
    await expect(form(page)).toBeHidden();

    fake.failHistory = true;
    await openClientEdit(page, 1);
    await openFold(page);
    await expect(fold(page).locator('[data-test="client-history-error"]')).toContainText('The history could not be loaded');
    await expect(lines(page)).toHaveCount(0);
  });
});
