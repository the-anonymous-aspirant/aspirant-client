import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app → Clients (system_3 #12307): Delete client. A client nothing
 *  names has "Delete client" at the Edit client footer's left; the first
 *  press arms it ("Delete Mara Esempio", with the line saying what else
 *  happens), and a press within 600 ms of arming is not answered
 *  (armedPress.js). A client that payments, invoices or expenses name has no
 *  button, only the line saying why (design c84205 for the way-out
 *  sentences). After a delete the dialog closes and the row's place reads the
 *  #12301 line. The fake answers as aspirant-server PR 272 does: each client
 *  carries `references`, and DELETE refuses a named client with 409
 *  client_in_use and the counts. Every name is invented; a catch-all /api/ →
 *  404 is registered FIRST. */

type Json = Record<string, any>;
type Refs = { payments: number; invoices: number; expenses: number };

const NONE: Refs = { payments: 0, invoices: 0, expenses: 0 };

const client = (id: number, name: string, references: Refs = NONE): Json => ({
  id, name, address: 'Erfundene Str. 1', email: '', paypal_email: '', iban: '', notes: '', phone: '', instagram_url: '', telegram_url: '',
  created_at: '2026-11-01T08:00:00Z', updated_at: '2026-11-01T08:00:00Z', references,
});

interface Fake {
  clients: Json[];
  // Counts the next DELETE answers 409 with, as when a payment named the
  // client after the list was read.
  conflict: Refs | null;
  requests: { method: string; path: string; body: Json }[];
}

const newFake = (clients: Json[]): Fake => ({ clients, conflict: null, requests: [] });

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData()!) : {};
    fake.requests.push({ method, path, body });
    if (path === '/invoicing/profile' && method === 'GET') {
      return json(route, 200, { saved: true, has_logo: false, profile: { full_name: 'F', address: 'A', steuernummer: '1', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    }
    if (path === '/invoicing/payments') return json(route, 200, { payments: [] });
    if (path === '/invoicing/invoices') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    const del = /^\/invoicing\/clients\/(\d+)$/.exec(path);
    if (del && method === 'DELETE') {
      const id = Number(del[1]);
      const found = fake.clients.find((c) => c.id === id);
      if (!found) return json(route, 404, { error: { code: 'not_found', message: 'Client not found' } });
      if (fake.conflict) {
        found.references = fake.conflict;
        return json(route, 409, { error: { code: 'client_in_use', message: 'Cannot be deleted: 1 payment names this client.', details: fake.conflict } });
      }
      fake.clients = fake.clients.filter((c) => c.id !== id);
      return json(route, 200, { deleted: id });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Clients' }).click();
  await expect(page.locator('[data-test="client-row"]').first()).toBeAttached();
}

const form = (page: Page) => page.locator('[data-test="client-form"]');
const deleteButton = (page: Page) => page.locator('[data-test="client-delete"]');
const effect = (page: Page) => page.locator('[data-test="client-delete-effect"]');
const inUse = (page: Page) => page.locator('[data-test="client-in-use"]');
const deletes = (fake: Fake) => fake.requests.filter((r) => r.method === 'DELETE');
const clientReads = (fake: Fake) => fake.requests.filter((r) => r.method === 'GET' && r.path === '/invoicing/clients').length;

const EFFECT = 'It cannot be restored. Its PayPal email and IBAN go with it; the change is kept in its history.';
const DELETED = 'Deleted from your client book: Mara Esempio. The change is kept in its history.';
const WAY_OUT = 'Move them to another client first: Edit a payment, then Client. Restore a removed payment first, or delete it for good.';

async function openClientEdit(page: Page, id: number): Promise<void> {
  const row = page.locator(`[data-test="client-row"][data-client-id="${id}"]`);
  const button = row.locator(`[data-test="client-edit-${id}"]`);
  if (await button.isVisible()) await button.click();
  else await row.locator('strong').first().click();
  await expect(form(page)).toBeVisible();
}

// Arms Delete and waits out the press-too-soon window (600 ms).
async function arm(page: Page): Promise<void> {
  await deleteButton(page).click();
  await expect(deleteButton(page)).toHaveText('Delete Mara Esempio');
  await page.waitForTimeout(700);
}

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`#12307 at ${size.width}: an unused client is deleted in two presses, and its place says so`, async ({ page }) => {
    await page.setViewportSize(size);
    const fake = newFake([client(1, 'Mara Esempio'), client(2, 'Luca Beispiel')]);
    await open(page, fake);
    await openClientEdit(page, 1);

    // At rest: the quiet button, no line.
    await expect(deleteButton(page)).toHaveText('Delete client');
    await expect(effect(page)).toHaveCount(0);

    // A fixed clock from here, as invoicing-manual's twin spec does: the
    // second press stays too soon until the test moves it, however slow the
    // box. Set once the dialog is open (a frozen clock stops AspModal's open).
    await page.clock.setFixedTime(new Date('2026-08-10T10:00:00Z'));
    // The first press arms and deletes nothing.
    await deleteButton(page).click();
    await expect(deleteButton(page)).toHaveText('Delete Mara Esempio');
    await expect(effect(page)).toHaveText(EFFECT);
    // A second press within 600 ms (a double-click's) is not answered.
    await deleteButton(page).click();
    await page.waitForTimeout(300);
    expect(deletes(fake)).toHaveLength(0);
    await expect(form(page)).toBeVisible();

    const readsBefore = clientReads(fake);
    await page.clock.setFixedTime(new Date('2026-08-10T10:00:00.700Z'));
    await deleteButton(page).click();
    await expect(form(page)).toBeHidden();
    expect(deletes(fake).map((r) => r.path)).toEqual(['/invoicing/clients/1']);

    // The row's place reads the line, which holds focus; the list is read again.
    const line = page.locator('[data-test="client-line"][data-client-id="1"]');
    await expect(line).toContainText(DELETED);
    await expect(line.locator('[data-test="row-line"]')).toBeFocused();
    await expect(page.locator('[data-test="client-row"][data-client-id="1"]')).toHaveCount(0);
    await expect(page.locator('[data-test="client-row"][data-client-id="2"]')).toBeAttached();
    await expect.poll(() => clientReads(fake)).toBeGreaterThan(readsBefore);
  });
}

test('#12307 at 1440: Delete stands at the footer\'s left, its line above the buttons', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fake = newFake([client(1, 'Mara Esempio')]);
  await open(page, fake);
  await openClientEdit(page, 1);
  await arm(page);
  const del = await deleteButton(page).boundingBox();
  const cancel = await page.locator('[data-test="client-cancel"]').boundingBox();
  const save = await page.locator('[data-test="client-save"]').boundingBox();
  const note = await effect(page).boundingBox();
  expect(del!.x + del!.width).toBeLessThan(cancel!.x);
  expect(Math.abs(del!.y - save!.y)).toBeLessThan(2);
  expect(note!.y + note!.height).toBeLessThanOrEqual(del!.y + 1);
});

test('#12307 at 390: the armed Delete is last, its line under it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fake = newFake([client(1, 'Mara Esempio')]);
  await open(page, fake);
  await openClientEdit(page, 1);
  await arm(page);
  const del = await deleteButton(page).boundingBox();
  const cancel = await page.locator('[data-test="client-cancel"]').boundingBox();
  const note = await effect(page).boundingBox();
  expect(del!.y).toBeGreaterThan(cancel!.y + cancel!.height);
  expect(note!.y).toBeGreaterThanOrEqual(del!.y + del!.height - 1);
});

test('#12307: any change to the form disarms Delete', async ({ page }) => {
  const fake = newFake([client(1, 'Mara Esempio')]);
  await open(page, fake);
  await openClientEdit(page, 1);
  await arm(page);
  await form(page).locator('input[data-test="client-phone-input"], [data-test="client-phone-input"] input').first().fill('+49 30 1234567');
  await expect(deleteButton(page)).toHaveText('Delete client');
  await expect(effect(page)).toHaveCount(0);
  expect(deletes(fake)).toHaveLength(0);
});

test.describe('#12307 a client that something names has no Delete', () => {
  const cases: { refs: Refs; line: string }[] = [
    { refs: { payments: 3, invoices: 2, expenses: 0 }, line: 'Cannot be deleted: 3 payments and 2 invoices name this client.' },
    // Only payments: the way out a payment's Client field offers, and the
    // restore sentence with it (design c84205, corrections 1 and 2).
    { refs: { payments: 3, invoices: 0, expenses: 0 }, line: `Cannot be deleted: 3 payments name this client. ${WAY_OUT}` },
    // An expense counts, and no screen moves one: no way-out line.
    { refs: { payments: 2, invoices: 0, expenses: 1 }, line: 'Cannot be deleted: 2 payments and 1 expense name this client.' },
    { refs: { payments: 0, invoices: 1, expenses: 0 }, line: 'Cannot be deleted: 1 invoice names this client.' },
  ];
  for (const c of cases) {
    test(`${c.refs.payments} payments, ${c.refs.invoices} invoices, ${c.refs.expenses} expenses`, async ({ page }) => {
      const fake = newFake([client(1, 'Mara Esempio', c.refs)]);
      await open(page, fake);
      await openClientEdit(page, 1);
      await expect(inUse(page)).toHaveText(c.line);
      await expect(deleteButton(page)).toHaveCount(0);
      await expect(page.locator('[data-test="client-save"]')).toBeVisible();
    });
  }
});

test('#12307: a delete refused in between swaps the button for the line, and the list is read again', async ({ page }) => {
  const fake = newFake([client(1, 'Mara Esempio')]);
  await open(page, fake);
  await openClientEdit(page, 1);
  await arm(page);
  fake.conflict = { payments: 1, invoices: 0, expenses: 0 };
  const readsBefore = clientReads(fake);
  await deleteButton(page).click();
  await expect(inUse(page)).toHaveText(`Cannot be deleted: 1 payment names this client. ${WAY_OUT}`);
  await expect(inUse(page)).toBeFocused();
  await expect(deleteButton(page)).toHaveCount(0);
  await expect(form(page)).toBeVisible();
  await expect(page.locator('[data-test="client-error"]')).toHaveCount(0);
  await expect.poll(() => clientReads(fake)).toBeGreaterThan(readsBefore);
});
