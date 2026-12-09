import fs from 'node:fs';
import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { pastDeaf } from './helpers/armedPress';
import { openWaysIn } from './helpers/waysIn';
import { STALE, withoutRowIds } from '../../src/components/invoicing/refusals.js';

/** system_3 #12322 (from the #11498 review, C1-22, C1-18, C2-6, C1-14): while
 *  a write is in flight, the buttons beside it send nothing, no exit closes or
 *  asks, and a download's state stays with that download. Each case holds the
 *  first request of its kind behind a gate, as the review's route1.mjs did,
 *  then checks the screen, then lets it answer. Fake API only: a catch-all
 *  /api/ → 404 is registered first, and every name is invented.
 *
 *  With EVIDENCE_DIR set, the held issue also saves the draft's footer there
 *  (the task's one capture, at 390 and 1440). */

type Json = Record<string, any>;

interface Fake {
  invoices: Json[];
  requests: Array<{ method: string; path: string; body: string }>;
  // The first request whose "METHOD path" (and, when set, body) matches waits
  // for its gate; later ones are answered at once.
  holds: Array<{ key: string; body?: RegExp; gate: Promise<void> }>;
  // Answers for the next PayPal imports, in order; then a plain one.
  imports: Array<[number, Json]>;
  // An answer in place of the fake's own for "METHOD path".
  answers: Record<string, [number, Json]>;
}

const PAYMENTS = [
  { id: 10, kind: 'incoming', source: 'paypal', transaction_id: 'TX1', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: 'pay@galerie.test', note: 'Wandbild Juli', category: 'paid_work', client_id: 1 },
  { id: 11, kind: 'incoming', source: 'paypal', transaction_id: 'TX2', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', gross_cents: 12000, sender_name: 'Galerie Nord', sender_email: 'pay@galerie.test', note: 'Portrait', category: 'paid_work', client_id: 1 },
];

const issued = (id: number, number: string): Json => ({
  id, status: 'issued', client_id: 1, client_name: 'Galerie Nord', invoice_number: number, number, issue_date: '2026-09-02T00:00:00Z',
  service_date_from: '2026-07-14T00:00:00Z', service_date_to: '2026-07-14T00:00:00Z', vat_rate_bp: 0, total_cents: 1000 * id, currency: 'EUR',
});

const statementRow = (n: number): Json => ({
  document_kind: 'n26_account_statement',
  transaction_id: `stmt-00000000000000000000000${n}`,
  paid_on: `2026-08-0${n}`,
  currency: 'EUR',
  gross_cents: 10000 * n,
  fee_cents: 0,
  net_cents: 10000 * n,
  sender_name: n === 1 ? 'Luca Beispiel' : 'Ada Muster',
  note: `Auftrag ${n}`,
  already_imported: false,
});

const outgoing = (n: number): Json => ({
  transaction_id: `8HH8888${n}HH8888888`, paid_on: `2026-07-2${n}`, currency: 'EUR', amount_cents: 2500 * n,
  payee_name: n === 1 ? 'Laden Beispiel' : 'Papier Muster', note: 'Pinsel', already_imported: false,
});

const newFake = (over: Partial<Fake> = {}): Fake => ({ invoices: [], requests: [], holds: [], imports: [], answers: {}, ...over });

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

function gate(): { p: Promise<void>; open: () => void } {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

function detail(inv: Json): Json {
  const items = PAYMENTS.map((p, i) => ({ id: i + 1, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents }));
  return { invoice: inv, line_items: items, payments: PAYMENTS, warnings: [] };
}

// The fake's own answer: [status, body], or a function that fulfils itself.
function answer(fake: Fake, method: string, path: string, body: string): [number, Json] | ((route: Route) => Promise<void>) {
  if (path === '/invoicing/profile') {
    return [200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } }];
  }
  if (path === '/invoicing/clients') return [200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2', email: '', paypal_email: '' }] }];
  if (path === '/invoicing/expenses') return [200, { expenses: [] }];
  if (path === '/invoicing/payments' && method === 'GET') return [200, { payments: PAYMENTS }];
  if (path === '/invoicing/audit-events') return [200, { events: [] }];
  if (path === '/invoicing/payers/candidates') return [200, { payers: [], left_out: { paypal_to_n26: 0, other_category: 0, no_name: 0 } }];
  if (path === '/invoicing/expense-categories') {
    return [200, { categories: [
      { id: 1, name: 'materials and supplies', counts_as: 'materials and supplies', builtin: true, removed_at: null, created_at: '2026-10-01T09:00:00Z' },
      { id: 2, name: 'other', counts_as: 'other', builtin: true, removed_at: null, created_at: '2026-10-01T09:00:00Z' },
    ] }];
  }
  if (path === '/invoicing/validation') return [200, { ok: true, violations: [], warnings: [] }];
  if (path === '/invoicing/export/invoices.csv') {
    return (route) => route.fulfill({ status: 200, contentType: 'text/csv', body: '﻿Rechnungsnummer;Status\n2026-001;issued\n' });
  }
  if (path === '/invoicing/export/invoices-merged.pdf') {
    return (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n' });
  }
  if (path === '/invoicing/payments/import' && method === 'POST') {
    return fake.imports.shift() || [200, { summary: { rows_read: 1, imported: 1, duplicates: 0, skipped: 0, withdrawals: 0, skipped_reasons: {} }, expense_candidates: [] }];
  }
  if (path === '/invoicing/payments/import-n26/parse' && method === 'POST') {
    return [200, { files: [{ filename: 'statement.pdf', document_kind: 'n26_account_statement', candidates: [statementRow(1), statementRow(2)] }] }];
  }
  const confirmed = (rows: number): [number, Json] => [200, { summary: { confirmed: rows, duplicates: 0 } }];
  if (method === 'POST' && /^\/invoicing\/(payments|expenses)\/import-n26\/confirm$|^\/invoicing\/expenses\/import-paypal\/confirm$/.test(path)) {
    return confirmed((JSON.parse(body || '{}').rows || []).length);
  }
  if (path === '/invoicing/invoices' && method === 'GET') return [200, { invoices: fake.invoices.map((i) => ({ client_name: 'Galerie Nord', ...i })) }];
  if (path === '/invoicing/invoices' && method === 'POST') {
    const inv = { id: 100 + fake.invoices.length, status: 'draft', client_id: 1, service_date_from: '2026-07-14T00:00:00Z', service_date_to: '2026-07-20T00:00:00Z', vat_rate_bp: 1900, currency: 'EUR', invoice_number: null, issue_date: null, total_cents: 47000 };
    fake.invoices.push(inv);
    return [201, detail(inv)];
  }
  const m = path.match(/^\/invoicing\/invoices\/(\d+)(\/issue|\/cancel)?$/);
  if (m) {
    const inv = fake.invoices.find((i) => i.id === Number(m[1]))!;
    if (!m[2] && (method === 'GET' || method === 'PUT')) return [200, detail(inv)];
    if (!m[2] && method === 'DELETE') {
      fake.invoices = fake.invoices.filter((i) => i.id !== inv.id);
      return (route) => route.fulfill({ status: 204, body: '' });
    }
    if (m[2] === '/issue') {
      Object.assign(inv, { status: 'issued', invoice_number: '2026-001', number: 1, issue_date: '2026-10-21T00:00:00Z' });
      return [200, detail(inv)];
    }
    if (m[2] === '/cancel') {
      Object.assign(inv, { status: 'cancelled', cancelled_at: '2026-10-22T09:00:00Z' });
      return [200, detail(inv)];
    }
  }
  return [404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } }];
}

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() || '';
    fake.requests.push({ method, path: path + url.search, body });
    const key = `${method} ${path}`;
    const at = fake.holds.findIndex((h) => h.key === key && (!h.body || h.body.test(body)));
    // Read now, as a server would; only its arrival waits.
    const own = fake.answers[key] || answer(fake, method, path, body);
    if (at >= 0) {
      const [h] = fake.holds.splice(at, 1);
      await h.gate;
    }
    if (typeof own === 'function') return own(route);
    return json(route, own[0], own[1]);
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Invoices', level: 1 })).toBeVisible();
}

function hold(fake: Fake, key: string, body?: RegExp): () => void {
  const g = gate();
  fake.holds.push({ key, body, gate: g.p });
  return g.open;
}

const T = (page: Page, k: string) => page.locator(`[data-test="${k}"]`);
// "Issue invoice…", or "Issue now" while armed. A press disarms it, so while
// the issue runs it reads "Issue invoice…" again.
const issueButton = (page: Page) => page.locator('[data-test="draft-issue"], [data-test="issue-confirm-button"]');
const editor = (page: Page, status: string) => page.locator(`[data-test="invoice-editor"][data-status="${status}"]`);
const sent = (fake: Fake, method: string, tail: RegExp) => fake.requests.filter((r) => r.method === method && tail.test(r.path));
const writes = (fake: Fake) => fake.requests.filter((r) => r.method !== 'GET');
const busy = (button: Locator) => expect(button).toHaveAttribute('aria-busy', 'true');
const atRest = (button: Locator) => expect(button).not.toHaveAttribute('aria-busy', 'true');

async function openDraft(page: Page): Promise<void> {
  await page.getByRole('checkbox', { name: 'Select TX1' }).check();
  await page.getByRole('checkbox', { name: 'Select TX2' }).check();
  await T(page, 'create-invoice').click();
  await expect(editor(page, 'draft')).toBeVisible();
}

// Esc with focus in the dialog's own panel, as a reader's would be.
async function escapeInDialog(page: Page): Promise<void> {
  await page.getByRole('dialog').last().focus();
  await page.keyboard.press('Escape');
}

for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`#12322 the draft at ${size.width}: one write at a time`, () => {
    test.use({ viewport: size });

    test('during a held issue "Save draft" and the line controls are disabled, a forced press sends nothing, and the issued invoice opens with no error', async ({ page }) => {
      const fake = newFake();
      await open(page, fake);
      await openDraft(page);
      await T(page, 'draft-issue').click();
      await pastDeaf(page);
      const release = hold(fake, 'POST /invoicing/invoices/100/issue');
      await T(page, 'issue-confirm-button').click();
      await expect.poll(() => sent(fake, 'POST', /\/issue$/).length).toBe(1);
      const putsBefore = sent(fake, 'PUT', /\/invoices\/\d+$/).length;

      // Ruling 1: the pressed button works; every other that sends is off.
      await busy(issueButton(page));
      await expect(T(page, 'draft-save')).toBeDisabled();
      await atRest(T(page, 'draft-save'));
      await expect(T(page, 'draft-delete')).toBeDisabled();
      await expect(T(page, 'draft-add-line')).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Remove line 1' })).toBeDisabled();
      await expect(T(page, 'draft-take-off').first()).toBeDisabled();

      const dir = process.env.EVIDENCE_DIR;
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        await page.locator('[role="dialog"] .modal__footer').last().screenshot({ path: `${dir}/draft-footer-held-issue-${size.width}.png` });
      }

      // A forced press reaches nothing: no save is sent beside the issue.
      await T(page, 'draft-save').click({ force: true });
      await page.waitForTimeout(400);
      expect(sent(fake, 'PUT', /\/invoices\/\d+$/), 'no save beside the issue').toHaveLength(putsBefore);
      await expect(editor(page, 'draft')).toBeVisible();

      release();
      // Ruling 5: the issued invoice opens with no refusal on it.
      await expect(editor(page, 'issued')).toBeVisible();
      await expect(T(page, 'invoice-error')).toHaveCount(0);
      expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(1);
      expect(sent(fake, 'PUT', /\/invoices\/\d+$/)).toHaveLength(putsBefore);
    });
  });
}

test.describe('#12322 one write at a time, at 1440', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('during a held save only "Save draft" shows it working, and the issue and delete are off', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    const release = hold(fake, 'PUT /invoicing/invoices/100');
    await T(page, 'draft-save').click();
    await expect.poll(() => sent(fake, 'PUT', /\/invoices\/100$/).length).toBe(1);
    await busy(T(page, 'draft-save'));
    await expect(T(page, 'draft-issue')).toBeDisabled();
    await atRest(T(page, 'draft-issue'));
    await expect(T(page, 'draft-delete')).toBeDisabled();
    await atRest(T(page, 'draft-delete'));
    release();
    await expect(editor(page, 'draft')).toHaveCount(0);
    expect(writes(fake).filter((r) => r.method !== 'POST' || r.path !== '/invoicing/invoices')).toHaveLength(1);
  });

  test('during a held delete "Delete this draft" shows it working and "Save draft" is off', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    await T(page, 'draft-delete').click();
    await pastDeaf(page);
    const release = hold(fake, 'DELETE /invoicing/invoices/100');
    await T(page, 'draft-delete').click();
    await expect.poll(() => sent(fake, 'DELETE', /\/invoices\/100$/).length).toBe(1);
    await busy(T(page, 'draft-delete'));
    await expect(T(page, 'draft-save')).toBeDisabled();
    await atRest(T(page, 'draft-save'));
    release();
    await expect(T(page, 'invoice-editor')).toHaveCount(0);
    expect(sent(fake, 'PUT', /\/invoices\/\d+$/)).toHaveLength(0);
  });

  test('a PayPal date order: from the first press both buttons are off, and one import is sent', async ({ page }) => {
    const fake = newFake({
      imports: [[400, { error: { code: 'date_order_ambiguous', message: 'every date reads both ways' } }]],
    });
    await open(page, fake);
    await openWaysIn(page);
    await T(page, 'payments-file').setInputFiles({ name: 'activity.csv', mimeType: 'text/csv', buffer: Buffer.from('"Date","Gross"\n"07/08/2026","21,00"\n') });
    await expect(T(page, 'date-order')).toBeVisible();
    const release = hold(fake, 'POST /invoicing/payments/import', /name="date_order"/);
    await T(page, 'date-order-dmy').click();
    const ordered = () => sent(fake, 'POST', /^\/invoicing\/payments\/import$/).filter((r) => /name="date_order"/.test(r.body));
    await expect.poll(() => ordered().length).toBe(1);

    await busy(T(page, 'date-order-dmy'));
    await expect(T(page, 'date-order-mdy')).toBeDisabled();
    await atRest(T(page, 'date-order-mdy'));
    await T(page, 'date-order-mdy').click({ force: true });
    await T(page, 'date-order-dmy').click({ force: true });
    await page.waitForTimeout(400);
    expect(ordered(), 'one import of the file with a date order').toHaveLength(1);
    expect(ordered()[0].body).toMatch(/name="date_order"\r\n\r\ndmy/);

    release();
    await expect(T(page, 'import-summary')).toContainText('1 imported');
    expect(ordered()).toHaveLength(1);
  });

  test('the N26 review: Esc during a held confirm neither asks nor closes', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openWaysIn(page);
    await T(page, 'n26-file-input').setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% invented\n%%EOF\n') });
    const review = T(page, 'n26-review');
    await expect(review).toBeVisible();
    // One row unticked: a change the exit guard would otherwise ask about.
    await review.getByRole('checkbox').first().uncheck();
    const release = hold(fake, 'POST /invoicing/payments/import-n26/confirm');
    await T(page, 'n26-confirm').click();
    await expect.poll(() => sent(fake, 'POST', /import-n26\/confirm$/).length).toBe(1);

    await escapeInDialog(page);
    await page.waitForTimeout(400);
    await expect(T(page, 'unsent-ask')).toHaveCount(0);
    await expect(review).toBeVisible();

    release();
    await expect(review).toBeHidden();
    await expect(T(page, 'unsent-ask')).toHaveCount(0);
  });

  test('"Add PayPal expenses": Esc during a held confirm neither asks nor closes, and a refusal leaves it able to close', async ({ page }) => {
    const fake = newFake({
      imports: [[200, { summary: { rows_read: 3, imported: 1, duplicates: 0, skipped: 0, withdrawals: 0, skipped_reasons: {} }, expense_candidates: [outgoing(1), outgoing(2)] }]],
    });
    await open(page, fake);
    await openWaysIn(page);
    await T(page, 'payments-file').setInputFiles({ name: 'activity.csv', mimeType: 'text/csv', buffer: Buffer.from('"Date","Gross"\n"21.07.2026","-25,00"\n') });
    const review = T(page, 'paypal-expenses-review');
    await expect(review).toBeVisible();
    // Nothing is ticked at first: one ticked is the change the exit guard
    // would otherwise ask about.
    await review.getByRole('checkbox').first().check();

    // First a refusal: the dialog is free again after it (the review's added
    // check, #12322 "After an independent review" point 1).
    fake.answers['POST /invoicing/expenses/import-paypal/confirm'] = [500, { error: { code: 'internal', message: 'the server did not answer' } }];
    await T(page, 'paypal-expenses-confirm').click();
    await expect(T(page, 'paypal-expenses-error')).toBeVisible();
    await atRest(T(page, 'paypal-expenses-confirm'));
    delete fake.answers['POST /invoicing/expenses/import-paypal/confirm'];

    const release = hold(fake, 'POST /invoicing/expenses/import-paypal/confirm');
    await T(page, 'paypal-expenses-confirm').click();
    await expect.poll(() => sent(fake, 'POST', /import-paypal\/confirm$/).length).toBe(2);
    await escapeInDialog(page);
    await page.waitForTimeout(400);
    await expect(T(page, 'unsent-ask')).toHaveCount(0);
    await expect(review).toBeVisible();

    release();
    await expect(review).toBeHidden();
  });

  test('a merged PDF held, Close, then "Invoice list (CSV)", then release: the single-PDF button is at rest and the ticks are live', async ({ page }) => {
    const fake = newFake({ invoices: [issued(3, '2026-003'), issued(1, '2026-001')] });
    await open(page, fake);
    await page.getByRole('tab', { name: 'Invoices' }).click();
    await expect(T(page, 'invoice-row')).toHaveCount(2);
    const tick = (n: string) => page.getByRole('checkbox', { name: `Select invoice ${n}` });
    await tick('2026-001').check();
    await tick('2026-003').check();

    const release = hold(fake, 'GET /invoicing/export/invoices-merged.pdf');
    await T(page, 'download-merged').click();
    await expect.poll(() => sent(fake, 'GET', /invoices-merged\.pdf/).length).toBe(1);
    await busy(T(page, 'download-merged'));
    await expect(tick('2026-001')).toBeDisabled();

    await escapeInDialog(page);
    await expect(T(page, 'validation-screen')).toHaveCount(0);
    const csv = page.waitForEvent('download');
    await T(page, 'export-all-csv').click();
    await csv;
    await page.keyboard.press('Escape');

    const pdf = page.waitForEvent('download');
    release();
    await pdf;
    await atRest(T(page, 'download-merged'));
    await expect(T(page, 'download-merged')).toBeEnabled();
    await expect(tick('2026-001')).toBeEnabled();
    await expect(tick('2026-003')).toBeEnabled();
  });

  test('a refused cancel names no row id: "not_issued" reads as a stale screen', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    await T(page, 'draft-issue').click();
    await pastDeaf(page);
    await T(page, 'issue-confirm-button').click();
    await expect(editor(page, 'issued')).toBeVisible();
    fake.answers['POST /invoicing/invoices/100/cancel'] = [409, { error: { code: 'not_issued', message: 'invoice 100 is no longer issued' } }];
    await T(page, 'invoice-cancel').click();
    await page.locator('textarea[data-test="cancel-reason"], [data-test="cancel-reason"] textarea').first().fill('Falscher Betrag');
    await pastDeaf(page);
    await T(page, 'invoice-cancel-confirm').click();
    await expect(T(page, 'invoice-error')).toHaveText(STALE);
    await expect(T(page, 'invoice-error')).not.toContainText('100');
  });
});

test.describe('#12322 ruling 4: a server sentence loses its row ids', () => {
  test('the invoice on screen is named by its number, or as "this draft" before it has one', () => {
    expect(withoutRowIds('invoice 44 is issued and can no longer be changed', { id: 44, number: '2026-022' })).toBe('Invoice 2026-022 is issued and can no longer be changed');
    expect(withoutRowIds('invoice 44 is no longer a draft', { id: 44, number: null })).toBe('This draft is no longer a draft');
    expect(withoutRowIds('only an issued invoice can be cancelled; invoice 44 is draft', { id: 44 })).toBe('only an issued invoice can be cancelled; this draft is draft');
  });

  test('any other row is named by what it is, and an invoice number is left as it is', () => {
    expect(withoutRowIds('payment 12 is listed twice')).toBe('A payment is listed twice');
    expect(withoutRowIds('payment PP-1 is already on issued invoice 7', { id: 44 })).toBe('payment PP-1 is already on another invoice');
    expect(withoutRowIds('invoice 2026-003 is cancelled', { id: 2026 })).toBe('invoice 2026-003 is cancelled');
    expect(withoutRowIds('')).toBe('');
    // After a prefix the sentence keeps its own first letter.
    expect(`Nothing was removed: ${withoutRowIds('payment PP-P2 is on issued invoice 2026-015')}`).toBe('Nothing was removed: payment PP-P2 is on issued invoice 2026-015');
  });
});
