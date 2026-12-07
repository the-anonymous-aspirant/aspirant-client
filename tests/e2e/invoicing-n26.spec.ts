import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { expectTickArea } from './helpers/tickArea';
import { openWaysIn } from './helpers/waysIn';
import { expectRefusalReads } from './helpers/refusalInk';

/** N26 PDF import in the Invoices app (system_3 #9760-B1), over aspirant-server's
 *  /api/invoicing/payments/import-n26/{parse,confirm} (#9812). Parse stores
 *  nothing and returns candidate rows per file; the owner confirms or skips each
 *  row; confirm stores the kept rows. Every call is answered by an in-memory
 *  fake, with a catch-all /api/ → 404 registered FIRST (see invoicing.spec.ts).
 *
 *  The uploaded files are look-alike stand-ins: the client never reads PDF
 *  bytes (the fake answers the parse), and every name, amount and reference
 *  below is invented. */

type Json = Record<string, any>;

interface Fake {
  payments: Json[];
  // Parse result per uploaded filename; an unknown name reads as not N26.
  parsed: Record<string, Json>;
  confirmFailure?: { status: number; body: Json };
  // When set, the parse answers only after this settles (an import in flight).
  holdParse?: Promise<void>;
  // #10432: the expense book behind /invoicing/expenses/import-n26/confirm.
  expenses?: Json[];
  expenseCategories?: string[];
  categoriesFailure?: boolean;
  expenseConfirmFailure?: { status: number; body: Json };
  // #10634: payments ze removed or deleted for good, by transaction id; the
  // confirm skips them and counts them (server PR 196).
  priorPayments?: Record<string, 'removed' | 'deleted'>;
  requests: Array<{ method: string; path: string; body: string; contentType: string }>;
}

const confirmation = (over: Json = {}): Json => ({
  document_kind: 'n26_transfer_confirmation',
  transaction_id: 'a1b2c3d4-0e15-4a6f-9bd0-000000000001',
  paid_on: '2026-07-14',
  currency: 'EUR',
  gross_cents: 25000,
  fee_cents: 0,
  net_cents: 25000,
  sender_name: 'Mara Esempio',
  note: 'Wandbild Juli',
  already_imported: false,
  ...over,
});

const statementRow = (n: number, over: Json = {}): Json => ({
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
  ...over,
});

function newFake(over: Partial<Fake> = {}): Fake {
  return {
    payments: [
      { id: 10, kind: 'incoming', source: 'paypal', transaction_id: 'TX1', paid_on: '2026-07-01T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: '', note: '', category: 'uncategorised', client_id: null },
    ],
    parsed: {
      'conferma.pdf': { filename: 'conferma.pdf', document_kind: 'n26_transfer_confirmation', candidates: [confirmation()] },
      'statement.pdf': { filename: 'statement.pdf', document_kind: 'n26_account_statement', candidates: [statementRow(1), statementRow(2)] },
    },
    requests: [],
    ...over,
  };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mockInvoicing(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() || '';
    fake.requests.push({ method, path, body, contentType: req.headers()['content-type'] || '' });

    if (path === '/invoicing/profile' && method === 'GET') {
      return json(route, 200, {
        profile: { full_name: 'Flower Example', address: 'Beispielstraße 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 },
        saved: true,
      });
    }
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: [] });
    if (path === '/invoicing/payments' && method === 'GET') {
      // The removed list holds the removed payments only, as the server's does (#12289).
      const removed = new URL(req.url()).searchParams.get('removed') === 'true';
      return json(route, 200, { payments: fake.payments.filter((p: any) => !!p.removed_at === removed) });
    }
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/payments/import-n26/parse' && method === 'POST') {
      if (fake.holdParse) await fake.holdParse;
      const names = [...body.matchAll(/name="files"; filename="([^"]+)"/g)].map((m) => m[1]);
      const files = names.map((name) =>
        fake.parsed[name] || { filename: name, error: { code: 'not_n26_document', message: 'not an N26 transfer confirmation or account statement' } });
      return json(route, 200, { files });
    }
    if (path === '/invoicing/payments/import-n26/confirm' && method === 'POST') {
      if (fake.confirmFailure) return json(route, fake.confirmFailure.status, fake.confirmFailure.body);
      const rows: Json[] = JSON.parse(body).rows;
      let confirmed = 0;
      let duplicates = 0;
      let removedEarlier = 0;
      let deletedEarlier = 0;
      for (const row of rows) {
        const prior = fake.priorPayments && fake.priorPayments[row.transaction_id];
        if (prior) {
          duplicates++;
          if (prior === 'removed') removedEarlier++;
          else deletedEarlier++;
          continue;
        }
        if (fake.payments.some((p) => p.source === 'n26' && p.transaction_id === row.transaction_id)) {
          duplicates++;
          continue;
        }
        fake.payments.push({
          id: 100 + fake.payments.length, kind: 'incoming', source: 'n26', entry: 'import',
          transaction_id: row.transaction_id, paid_on: `${row.paid_on}T00:00:00Z`, currency: 'EUR',
          gross_cents: row.gross_cents, sender_name: row.sender_name, sender_email: '', note: row.note,
          category: 'uncategorised', client_id: null,
        });
        confirmed++;
      }
      return json(route, 200, { summary: { confirmed, duplicates, removed_earlier: removedEarlier, deleted_earlier: deletedEarlier } });
    }
    if (path === '/invoicing/expense-categories' && method === 'GET') {
      if (fake.categoriesFailure) return json(route, 500, { error: { code: 'internal_error', message: 'Error listing categories' } });
      const names = fake.expenseCategories || ['materials and supplies', 'travel', 'other'];
      return json(route, 200, { categories: names.map((name, i) => ({ id: i + 1, name, counts_as: name })) });
    }
    // #10432: the Book tab reads the stored expenses.
    // The removed list holds the removed expenses only, as the server's does
    // (system_3 #12289: the view opened from an expense clause shows them).
    if (path === '/invoicing/expenses' && method === 'GET') {
      const removed = new URL(req.url()).searchParams.get('removed') === 'true';
      return json(route, 200, { expenses: (fake.expenses || []).filter((e: any) => !!e.removed_at === removed) });
    }
    if (path === '/invoicing/expenses/restore' && method === 'POST') {
      const ids: number[] = JSON.parse(body || '{}').ids || [];
      for (const e of fake.expenses || []) if (ids.includes(e.id)) e.removed_at = null;
      return json(route, 200, { action: 'restore', ids });
    }
    // What the Book counts (system_3 #10635): the starting selection, Work only.
    if (path === '/invoicing/book/selection' && method === 'GET') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/expenses/import-n26/confirm' && method === 'POST') {
      if (fake.expenseConfirmFailure) return json(route, fake.expenseConfirmFailure.status, fake.expenseConfirmFailure.body);
      fake.expenses = fake.expenses || [];
      let confirmed = 0;
      let duplicates = 0;
      for (const row of JSON.parse(body).rows as Json[]) {
        if (fake.expenses.some((e) => e.transaction_id === row.transaction_id)) {
          duplicates++;
          continue;
        }
        fake.expenses.push({
          ...row, id: 700 + fake.expenses.length, source: 'n26', entry: 'import', client_id: null,
          reference: row.payee_name, paid_on: `${row.paid_on}T00:00:00Z`,
        });
        confirmed++;
      }
      return json(route, 200, { summary: { confirmed, duplicates } });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

// A look-alike stand-in: a PDF header and invented text, nothing from a real file.
const pdf = (name: string) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(`%PDF-1.4\n% look-alike N26 document for tests: ${name}\n%%EOF\n`),
});

// A look-alike CSV stand-in (system_3 #10534-C2): the fake answers the parse,
// so the bytes never need to be a real export; only the filename matters.
const csv = (name: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from('Booking Date,Partner Name,Amount (EUR)\n2026-10-03,Look-alike,10.00\n'),
});

async function open(page: Page, fake: Fake): Promise<void> {
  await mockInvoicing(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Invoices', level: 1 })).toBeVisible();
}

async function upload(page: Page, names: string[]): Promise<void> {
  await openWaysIn(page);
  await expect(page.locator('[data-test="n26-import"]')).toBeVisible();
  await page.locator('[data-test="n26-file-input"]').setInputFiles(names.map(pdf));
  await expect(page.locator('[data-test="n26-review"]')).toBeVisible();
}

const confirmRequests = (fake: Fake) =>
  fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/payments/import-n26/confirm');

const noSideScroll = (page: Page) =>
  page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth &&
    [...document.querySelectorAll('[role="dialog"] *')]
      .filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX))
      .every((el) => el.scrollWidth <= el.clientWidth + 1));

const summary = (page: Page) => page.locator('[data-test="n26-summary"]');

// read = imported + already imported + skipped + left out, on every path
// (design_agent c61091), + removed and deleted earlier when only payments
// carry those flags (#10634, design_agent c66252).
// The line adds up to every data row of the files (§3.130 Decision 4 as
// system_3 #12271 amends it): the money-in counts, plus the leading count of
// every other part of the line, money out and left out included.
async function expectSummaryAddsUp(page: Page): Promise<void> {
  const text = (await summary(page).innerText()).replace(/\s+/g, ' ');
  const read = Number(text.match(/read (\d+) rows?/)![1]);
  let accounted = 0;
  for (const t of await summary(page).locator('[data-test="n26-summary-in"]').allInnerTexts()) {
    const m = t.replace(/\s+/g, ' ').match(/(\d+) imported, (\d+) already imported, (\d+) skipped/);
    expect(m, t).not.toBeNull();
    accounted += Number(m![1]) + Number(m![2]) + Number(m![3]);
  }
  const parts = summary(page).locator([
    'n26-summary-looked-alike', 'n26-summary-removed', 'n26-summary-deleted',
    'n26-summary-paypal', 'n26-summary-space-transfer', 'n26-summary-zero',
  ].map((t) => `[data-test="${t}"]`).join(', ') + ', [data-test^="n26-summary-expenses-"]');
  for (const t of await parts.allInnerTexts()) accounted += Number(t.trim().match(/^(\d+)/)![1]);
  expect(read, text).toBe(accounted);
}
const checkbox = (page: Page, i: number) => page.locator('[data-test="n26-row"]').nth(i).locator('input[type="checkbox"]');

test.describe('#9760-B1 Invoices app — N26 PDF import, confirm each row', () => {
  test('two files: every row is listed, confirmed rows land uncategorised in the payments table', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openWaysIn(page);
    await expect(page.locator('[data-test="n26-import"]')).toHaveClass(/btn--secondary/);

    await upload(page, ['conferma.pdf', 'statement.pdf']);
    const parse = fake.requests.find((r) => r.path === '/invoicing/payments/import-n26/parse')!;
    expect(parse.contentType).toContain('multipart/form-data');
    expect([...parse.body.matchAll(/name="files"; filename="([^"]+)"/g)].map((m) => m[1])).toEqual(['conferma.pdf', 'statement.pdf']);

    // The kind is a fact about the file: once, on its group heading (c60358 item 3).
    const headings = page.locator('[data-test="n26-file-heading"]');
    await expect(headings.nth(0)).toHaveText('conferma.pdf · Transfer confirmation');
    await expect(headings.nth(1)).toHaveText('statement.pdf · Account statement');

    const rows = page.locator('[data-test="n26-row"]');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).not.toContainText('Transfer confirmation');
    await expect(rows.nth(0)).toContainText('Mara Esempio');
    await expect(rows.nth(0)).toContainText('€250.00');
    await expect(rows.nth(0).locator('[data-test="n26-row-meta"]')).toHaveText('14 Jul 2026 · Wandbild Juli');
    for (let i = 0; i < 3; i++) await expect(checkbox(page, i)).toBeChecked();
    expect(await noSideScroll(page)).toBe(true);

    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 3 payments');
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    const posted = JSON.parse(confirmRequests(fake)[0].body).rows;
    expect(posted.map((r: Json) => r.transaction_id)).toEqual([
      'a1b2c3d4-0e15-4a6f-9bd0-000000000001',
      statementRow(1).transaction_id,
      statementRow(2).transaction_id,
    ]);
    expect(posted[0]).toMatchObject({ document_kind: 'n26_transfer_confirmation', paid_on: '2026-07-14', gross_cents: 25000, currency: 'EUR' });

    // The line names its source (c60358 item 1).
    await expect(summary(page)).toHaveText('N26: read 3 rows from 2 files: 3 imported, 0 already imported, 0 skipped.');
    for (const txn of ['a1b2c3d4-0e15-4a6f-9bd0-000000000001', statementRow(1).transaction_id, statementRow(2).transaction_id]) {
      const row = page.locator(`[data-test="payment-row"][data-txn="${txn}"]`);
      await expect(row).toBeVisible();
      await expect(row.locator('[data-test="payment-category"], [data-test="row-category"]')).toContainText('Uncategorised');
    }
  });

  test('an unticked row is not posted and is counted as skipped; zero ticked disables Import and says why', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const confirm = page.locator('[data-test="n26-confirm"]');
    await checkbox(page, 0).uncheck();
    await checkbox(page, 1).uncheck();
    await expect(confirm).toHaveText('Import 0 payments');
    await expect(confirm).toBeDisabled();
    await expect(page.locator('[data-test="n26-tick-hint"]')).toHaveText('Select at least one row to import.');

    await checkbox(page, 0).check();
    await expect(page.locator('[data-test="n26-tick-hint"]')).toHaveCount(0);
    await expect(confirm).toHaveText('Import 1 payment');
    await confirm.click();

    const posted = JSON.parse(confirmRequests(fake)[0].body).rows;
    expect(posted.map((r: Json) => r.transaction_id)).toEqual([statementRow(1).transaction_id]);
    await expect(summary(page)).toHaveText('N26: read 2 rows from 1 file: 1 imported, 0 already imported, 1 skipped.');
    await expect(page.locator(`[data-test="payment-row"][data-txn="${statementRow(2).transaction_id}"]`)).toHaveCount(0);
  });

  test('a row already imported has no checkbox; a same-date-and-amount row starts unticked and names the payment it matches', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].candidates = [
      statementRow(1, { already_imported: true }),
      statementRow(2, { possible_duplicate_of: 10 }),
      statementRow(3, { possible_duplicate_of: 999 }),
      statementRow(4),
    ];
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const rows = page.locator('[data-test="n26-row"]');
    await expect(rows.nth(0).locator('[data-test="n26-row-imported"]')).toHaveText('Already imported');
    // Absent, not disabled (§3.22, design_agent c60363); its text still lines up.
    await expect(checkbox(page, 0)).toHaveCount(0);
    const payerLeft = (i: number) =>
      rows.nth(i).locator('.n26-row__payer').evaluate((el) => Math.round(el.getBoundingClientRect().left));
    expect(await payerLeft(0)).toBe(await payerLeft(1));
    // Named when the matched payment is loaded; generic when it is not.
    await expect(rows.nth(1).locator('[data-test="n26-row-duplicate"]')).toHaveText(
      "Same date and amount as Galerie Nord's payment on 1 Jul 2026. Select it only if it is a different payment.",
    );
    await expect(rows.nth(2).locator('[data-test="n26-row-duplicate"]')).toHaveText(
      'Same date and amount as a payment already here. Select it only if it is a different payment.',
    );
    await expect(checkbox(page, 1)).not.toBeChecked();
    await expect(checkbox(page, 2)).not.toBeChecked();
    await expect(checkbox(page, 3)).toBeChecked();

    await page.locator('[data-test="n26-confirm"]').click();
    const posted = JSON.parse(confirmRequests(fake)[0].body).rows;
    expect(posted.map((r: Json) => r.transaction_id)).toEqual([statementRow(4).transaction_id]);
    // The two the review left unticked are not zir skips (system_3 #12271 ruling 2).
    await expect(summary(page)).toHaveText(
      'N26: read 4 rows from 1 file: 1 imported, 1 already imported, 0 skipped, 2 looked like payments already in your book and were not imported.',
    );
    await expectSummaryAddsUp(page);
  });

  test('a file the server cannot read shows its error, and stays named in the summary after the dialog closes', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'holiday-photo.pdf']);

    await expect(page.locator('[data-test="n26-file"]').nth(1).locator('[data-test="n26-file-error"]')).toHaveText(
      'This is not an N26 transfer confirmation or account statement.',
    );
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(summary(page)).toHaveText(
      'N26: read 1 row from 2 files: 1 imported, 0 already imported, 0 skipped. 1 file could not be read: holiday-photo.pdf (not an N26 document).',
    );
  });

  test('when no file yields a payment the footer has only Close and says why; the failure stays in the summary', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['holiday-photo.pdf']);

    await expect(page.locator('[data-test="n26-confirm"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-nothing"]')).toHaveText('Nothing to import: no payment could be read from these files.');
    await page.locator('[data-test="n26-close"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(confirmRequests(fake)).toHaveLength(0);
    await expect(summary(page)).toHaveText(
      'N26: read 0 rows from 1 file: 0 imported, 0 already imported, 0 skipped. 1 file could not be read: holiday-photo.pdf (not an N26 document).',
    );
  });

  test('when every row is already imported the footer has only Close and says so', async ({ page }) => {
    const fake = newFake();
    fake.parsed['conferma.pdf'].candidates = [confirmation({ already_imported: true })];
    await open(page, fake);
    await upload(page, ['conferma.pdf']);

    await expect(page.locator('[data-test="n26-confirm"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-nothing"]')).toHaveText('Nothing new to import: every row is already imported.');
    await page.locator('[data-test="n26-close"]').click();
    await expect(summary(page)).toHaveText('N26: read 1 row from 1 file: 0 imported, 1 already imported, 0 skipped.');
  });

  // #9881: a credit whose payer is PayPal is zir own transfer, already counted
  // in the PayPal import; the server leaves it out and counts it per file.
  test('a file whose only row was a transfer from PayPal says so, and the footer and summary name it', async ({ page }) => {
    const fake = newFake();
    fake.parsed['paypal.pdf'] = { filename: 'paypal.pdf', document_kind: 'n26_transfer_confirmation', skipped: { paypal_transfer: 1 } };
    await open(page, fake);
    await upload(page, ['paypal.pdf']);

    const file = page.locator('[data-test="n26-file"]').nth(0);
    await expect(file.locator('[data-test="n26-file-paypal"]')).toHaveText(
      '1 transfer from PayPal left out: its payments come in through your PayPal import.',
    );
    await expect(file.locator('[data-test="n26-file-empty"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-row"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-nothing"]')).toHaveText('Nothing to import: every payment read is a transfer from PayPal.');
    await page.locator('[data-test="n26-close"]').click();
    expect(confirmRequests(fake)).toHaveLength(0);
    await expect(summary(page)).toHaveText(
      'N26: read 1 row from 1 file: 0 imported, 0 already imported, 0 skipped, 1 transfer from PayPal left out (its payments come in through PayPal).',
    );
    await expectSummaryAddsUp(page);
  });

  test('a statement with transfers from PayPal lists its other rows and names how many it left out', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].skipped = { paypal_transfer: 2 };
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'statement.pdf']);

    const files = page.locator('[data-test="n26-file"]');
    await expect(files.nth(0).locator('[data-test="n26-file-paypal"]')).toHaveCount(0);
    await expect(files.nth(1).locator('[data-test="n26-file-paypal"]')).toHaveText(
      '2 transfers from PayPal left out: their payments come in through your PayPal import.',
    );
    await expect(files.nth(1).locator('[data-test="n26-row"]')).toHaveCount(2);
    expect(await noSideScroll(page)).toBe(true);

    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(JSON.parse(confirmRequests(fake)[0].body).rows).toHaveLength(3);
    await expect(summary(page)).toHaveText(
      'N26: read 5 rows from 2 files: 3 imported, 0 already imported, 0 skipped, 2 transfers from PayPal left out (their payments come in through PayPal).',
    );
    await expectSummaryAddsUp(page);
  });

  // A move between zir own account and a Space (a Round-up, a Monthly
  // Rule, a plain transfer to or from a Space) is zir own money: the server
  // leaves it out (system_3 #10541) and the dialog says so, the same way it
  // does for a transfer from PayPal (design_agent c65358).
  test('a move between zir account and a Space is named as left out, and the summary counts it', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].skipped = { space_transfer: 1 };
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const file = page.locator('[data-test="n26-file"]').nth(0);
    await expect(file.locator('[data-test="n26-file-space-transfer"]')).toHaveText(
      '1 move between your account and a Space left out: it is your own money, not a payment or an expense.',
    );
    await expect(file.locator('[data-test="n26-file-empty"]')).toHaveCount(0);
    await expect(file.locator('[data-test="n26-file-unreadable"]')).toHaveCount(0);

    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    await expect(summary(page)).toHaveText(
      'N26: read 3 rows from 1 file: 2 imported, 0 already imported, 0 skipped, 1 move between your account and a Space left out (your own money).',
    );
    await expectSummaryAddsUp(page);
  });

  // Each kind of left-out row is its own line, PayPal first: a file with
  // both kinds shows both (design_agent c65358, D2).
  test('a statement with transfers from PayPal and moves to Spaces names both kinds, and the summary adds up', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].skipped = { paypal_transfer: 1, space_transfer: 3 };
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const file = page.locator('[data-test="n26-file"]').nth(0);
    await expect(file.locator('.n26-file__none')).toHaveText([
      '1 transfer from PayPal left out: its payments come in through your PayPal import.',
      '3 moves between your account and your Spaces left out: they are your own money, not payments or expenses.',
    ]);
    await expect(file.locator('[data-test="n26-file-empty"]')).toHaveCount(0);

    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    await expect(summary(page)).toHaveText(
      'N26: read 6 rows from 1 file: 2 imported, 0 already imported, 0 skipped, 1 transfer from PayPal left out (its payments come in through PayPal), 3 moves between your account and your Spaces left out (your own money).',
    );
    await expectSummaryAddsUp(page);
  });

  // A recognised statement that read no transaction says what is known and
  // what ze can check, not a quiet empty and not a claimed failure, and it
  // stays named after the dialog closes (design_agent c65358).
  test('a recognised statement that reads no transaction says so, and the summary still names it after close', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].candidates = [];
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const file = page.locator('[data-test="n26-file"]').nth(0);
    await expect(file.locator('[data-test="n26-file-unreadable"]')).toHaveText(
      "No transaction was found in this file. If the statement lists any, the importer does not know this layout yet: try N26's CSV export of the same month instead.",
    );
    await expect(file.locator('[data-test="n26-file-unreadable"]')).not.toHaveAttribute('role', 'alert');
    await expect(file.locator('[data-test="n26-file-empty"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-row"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveCount(0);
    await page.locator('[data-test="n26-close"]').click();
    await expect(summary(page)).toHaveText(
      'N26: read 0 rows from 1 file: 0 imported, 0 already imported, 0 skipped. 1 file read no transaction: statement.pdf.',
    );
  });

  // Dismissing without importing (close(false)) still adds up (c61091 item 3).
  test('cancelling a review with transfers from PayPal counts them as left out, apart from the skipped rows', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].skipped = { paypal_transfer: 2 };
    fake.parsed['conferma.pdf'].candidates = [confirmation({ already_imported: true })];
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'statement.pdf']);
    await page.locator('[data-test="n26-cancel"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(confirmRequests(fake)).toHaveLength(0);
    await expect(summary(page)).toHaveText(
      'N26: read 5 rows from 2 files: 0 imported, 1 already imported, 2 skipped, 2 transfers from PayPal left out (their payments come in through PayPal).',
    );
    await expectSummaryAddsUp(page);
  });

  test('Cancel imports nothing and reports every row as skipped', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await page.locator('[data-test="n26-cancel"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(confirmRequests(fake)).toHaveLength(0);
    await expect(summary(page)).toHaveText('N26: read 2 rows from 1 file: 0 imported, 0 already imported, 2 skipped.');
  });

  test('a server refusal on confirm stays in the dialog and stores nothing', async ({ page }) => {
    const fake = newFake({ confirmFailure: { status: 400, body: { error: { code: 'invalid_row', message: 'row 0: paid_on is in the future', field: 'rows', item: 1 } } } });
    await open(page, fake);
    await upload(page, ['conferma.pdf']);

    await page.locator('[data-test="n26-confirm"]').click();
    // The refused row named by its payer and day (system_3 #12300 ruling 3).
    await expect(page.locator('[data-test="n26-error"]')).toHaveText('Mara Esempio, 14 Jul 2026: this could not be imported.');
    await expectRefusalReads(page.locator('[data-test="n26-error"]'), 'N26ImportDialog');  // system_3 #12299
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();
    await expect(summary(page)).toHaveCount(0);
    await expect(page.locator('[data-test="payment-row"][data-txn="a1b2c3d4-0e15-4a6f-9bd0-000000000001"]')).toHaveCount(0);
  });

  test('more than ten PDFs at once are refused before any upload, never truncated', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await page.locator('[data-test="n26-file-input"]').setInputFiles(Array.from({ length: 11 }, (_, i) => pdf(`f${i}.pdf`)));
    await expect(page.locator('[data-test="import-error"]')).toHaveText('Choose at most 10 files at a time.');
    await expectRefusalReads(page.locator('[data-test="import-error"]'), 'PaymentsPanel: the page');  // system_3 #12299
    expect(fake.requests.filter((r) => r.path.includes('import-n26'))).toHaveLength(0);
  });

  test('while the N26 upload is being read, the PayPal import is disabled', async ({ page }) => {
    let release!: () => void;
    const fake = newFake({ holdParse: new Promise<void>((resolve) => { release = resolve; }) });
    await open(page, fake);
    await page.locator('[data-test="n26-file-input"]').setInputFiles([pdf('conferma.pdf')]);
    await openWaysIn(page);
    await expect(page.locator('[data-test="payments-import"]')).toBeDisabled();
    release();
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();
    await openWaysIn(page);
    await expect(page.locator('[data-test="payments-import"]')).toBeEnabled();
  });

  test('payer-written text in a parsed row renders as text, never as markup', async ({ page }) => {
    const fake = newFake();
    fake.parsed['conferma.pdf'].candidates = [confirmation({ sender_name: '<b>bold?</b>', note: '<img src=x onerror="window.__xss=1">' })];
    await open(page, fake);
    await upload(page, ['conferma.pdf']);

    const row = page.locator('[data-test="n26-row"]').first();
    await expect(row).toContainText('<b>bold?</b>');
    await expect(row).toContainText('<img src=x onerror="window.__xss=1">');
    await expect(row.locator('b, img')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  });
});

// #10534-C2: the N26 CSV export joins the existing N26 button rather than
// opening a fourth way in (design_agent c65276, §3.127 Decision 8).
test.describe('#10534-C2 N26 button takes the CSV export too', () => {
  test('the button and picker name both formats', async ({ page }) => {
    await open(page, newFake());
    await openWaysIn(page);
    await expect(page.locator('[data-test="n26-import"]')).toHaveText('Import N26 files');
    const input = page.locator('[data-test="n26-file-input"]');
    await expect(input).toHaveAttribute('aria-label', 'N26 CSV export or PDFs');
    await expect(input).toHaveAttribute('accept', '.csv,.pdf,text/csv,application/pdf');
  });

  test('a CSV file reads rows and carries the CSV export kind label, grouped with a PDF in the same review', async ({ page }) => {
    const fake = newFake();
    fake.parsed['export.csv'] = {
      filename: 'export.csv', document_kind: 'n26_csv_export',
      candidates: [confirmation({ transaction_id: 'csv-0000000000000000000000001', note: '' })],
    };
    await open(page, fake);
    await page.locator('[data-test="n26-file-input"]').setInputFiles([csv('export.csv'), pdf('conferma.pdf')]);
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();

    const headings = page.locator('[data-test="n26-file-heading"]');
    await expect(headings.nth(0)).toHaveText('export.csv · CSV export');
    await expect(headings.nth(1)).toHaveText('conferma.pdf · Transfer confirmation');
    await expect(page.locator('[data-test="n26-row"]')).toHaveCount(2);

    await page.locator('[data-test="n26-confirm"]').click();
    await expect(summary(page)).toHaveText('N26: read 2 rows from 2 files: 2 imported, 0 already imported, 0 skipped.');
  });

  test('a CSV with unrecognised headers fails by name, never by guessing columns', async ({ page }) => {
    const fake = newFake();
    fake.parsed['esportazione.csv'] = {
      filename: 'esportazione.csv',
      error: { code: 'csv_headers_unrecognised', message: 'column names not recognised: "Data contabile", "Importo"' },
    };
    await open(page, fake);
    await page.locator('[data-test="n26-file-input"]').setInputFiles([csv('esportazione.csv')]);
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();

    await expect(page.locator('[data-test="n26-file-error"]')).toHaveText(
      "The columns of this CSV are not N26's.",
    );
    await page.locator('[data-test="n26-close"]').click();
    await expect(summary(page)).toHaveText(
      'N26: read 0 rows from 1 file: 0 imported, 0 already imported, 0 skipped. 1 file could not be read: esportazione.csv (column names not recognised).',
    );
  });

  // The hint is statement-only (design_agent c65548): a CSV export that reads
  // zero rows must never be told to try the CSV export.
  test('a zero-row statement points at the CSV export; a zero-row CSV export does not', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].candidates = [];
    fake.parsed['empty.csv'] = { filename: 'empty.csv', document_kind: 'n26_csv_export', candidates: [] };
    await open(page, fake);
    await page.locator('[data-test="n26-file-input"]').setInputFiles([pdf('statement.pdf'), csv('empty.csv')]);
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();

    const files = page.locator('[data-test="n26-file"]');
    await expect(files.nth(0).locator('[data-test="n26-file-unreadable"]')).toHaveText(
      "No transaction was found in this file. If the statement lists any, the importer does not know this layout yet: try N26's CSV export of the same month instead.",
    );
    await expect(files.nth(1).locator('[data-test="n26-file-unreadable"]')).toHaveCount(0);
    await expect(files.nth(1).locator('[data-test="n26-file-empty"]')).toHaveText('No incoming payments in this file.');
  });

  test('a file that sniffs as neither a PDF nor a CSV says so by name', async ({ page }) => {
    const fake = newFake();
    fake.parsed['notes.txt'] = { filename: 'notes.txt', error: { code: 'not_a_pdf', message: 'the file is neither a PDF nor an N26 CSV export' } };
    await open(page, fake);
    await page.locator('[data-test="n26-file-input"]').setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }]);
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();
    await expect(page.locator('[data-test="n26-file-error"]')).toHaveText(
      'This is not a PDF or an N26 CSV export.',
    );
  });
});

// design_agent c60358: the three ways in sit right-aligned on ONE row at 641
// and 768px with the sidebar in its default state, each label whole
// (§3.115: scrollWidth − clientWidth ≤ 0). A 2+1 split goes back to design.
// Since "Enter payment by hand" (system_3 #9942) the three no longer fit one
// row at 768 with the sidebar open, and design_agent ruled the break
// (c61923, superseding c60358 there): one row or three stacked full width,
// never two and one. 641 (sidebar hidden) still held one row of three.
// "Enter expense by hand" made four (system_3 #10627, §3.143 Decision 2):
// they need 780px, so at both widths they take design_agent's 2×2 (c66159):
// by hand on the first row, the imports on the second, equal columns.
test.describe('#9760-B1 the head row holds the ways in', () => {
  for (const width of [641, 768] as const) {
    test(`at ${width}px the four ways in take a 2×2, no label clipped`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, newFake());
      const ids = ['manual-new', 'expense-new', 'payments-import', 'n26-import'];
      const m = await page.evaluate((ids) => {
        const els = ids.map((id) => document.querySelector(`[data-test="${id}"]`) as HTMLElement);
        return {
          tops: els.map((el) => Math.round(el.getBoundingClientRect().top)),
          overflow: els.map((el) => el.scrollWidth - el.clientWidth),
          widths: els.map((el) => Math.round(el.getBoundingClientRect().width)),
          row: Math.round(document.querySelector('.ways-in')!.getBoundingClientRect().width),
        };
      }, ids);
      console.log(`ways-in @${width}: ${JSON.stringify(m)}`);
      expect(new Set(m.tops).size, `rows: tops ${m.tops}`).toBe(2);
      expect([m.tops[0] === m.tops[1], m.tops[2] === m.tops[3]], 'by hand on row 1, imports on row 2').toEqual([true, true]);
      expect(Math.abs(m.widths[0] - m.widths[1]), 'equal columns').toBeLessThanOrEqual(1);
      for (const o of m.overflow) expect(o).toBeLessThanOrEqual(0);
    });
  }
});


// --- #10432-A1: a statement's outgoing rows, offered as work expenses ---

const outgoingRow = (n: number, over: Json = {}): Json => ({
  transaction_id: `stmt-ou00000000000000000000${n}`,
  paid_on: `2026-08-1${n}`,
  currency: 'EUR',
  amount_cents: 1000 * n + 90,
  payee_name: n === 1 ? 'Colorificio Esempio' : 'Supermercato Esempio',
  note: n === 1 ? 'Pigmenti e tele' : '',
  already_imported: false,
  ...over,
});

const withOutgoing = (outgoing: Json[], over: Partial<Fake> = {}): Fake =>
  newFake({
    parsed: {
      'conferma.pdf': { filename: 'conferma.pdf', document_kind: 'n26_transfer_confirmation', candidates: [confirmation()] },
      'statement.pdf': {
        filename: 'statement.pdf', document_kind: 'n26_account_statement',
        candidates: [statementRow(1), statementRow(2)], expense_candidates: outgoing,
      },
    },
    ...over,
  });

const expenseRows = (page: Page) => page.locator('[data-test="expense-row"]');
const expenseCheck = (page: Page, i: number) => expenseRows(page).nth(i).locator('input[type="checkbox"]');
const expenseConfirms = (fake: Fake) =>
  fake.requests.filter((r) => r.method === 'POST' && r.path === '/invoicing/expenses/import-n26/confirm');

async function pickExpenseCategory(page: Page, i: number, label: string): Promise<void> {
  await expenseRows(page).nth(i).locator('[data-test="expense-row-category"]').click();
  await page.getByRole('option', { name: label }).click();
}

test.describe('#10432-A1 N26 import — outgoing rows as work expenses', () => {
  test('outgoing rows sit in their own Expenses section, unticked; ticked ones post to the expense confirm with their category', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1), outgoingRow(2)]);
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'statement.pdf']);

    // Only the statement carries outgoing rows; the payment rows are as before.
    await expect(page.locator('[data-test="n26-row"]')).toHaveCount(3);
    const section = page.locator('[data-test="expense-section"]');
    await expect(section).toHaveCount(1);
    await expect(page.locator('[data-test="n26-file"]').nth(1).locator('[data-test="expense-section"]')).toBeVisible();
    await expect(expenseRows(page)).toHaveCount(2);
    await expect(expenseRows(page).nth(0)).toContainText('Colorificio Esempio');
    await expect(expenseRows(page).nth(0)).toContainText('€10.90');
    await expect(expenseRows(page).nth(0).locator('[data-test="expense-row-meta"]')).toHaveText('11 Aug 2026 · Pigmenti e tele');
    // Most of a statement's spending is not work: every expense starts unticked.
    for (let i = 0; i < 2; i++) await expect(expenseCheck(page, i)).not.toBeChecked();
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 3 payments');
    expect(await noSideScroll(page)).toBe(true);

    await expenseCheck(page, 0).check();
    await pickExpenseCategory(page, 0, 'materials and supplies');
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 3 payments and 1 expense');
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    // Payments and expenses each go to their own endpoint; neither carries the other.
    const payments = JSON.parse(confirmRequests(fake)[0].body).rows;
    expect(payments.map((r: Json) => r.transaction_id)).not.toContain(outgoingRow(1).transaction_id);
    expect(payments).toHaveLength(3);
    expect(expenseConfirms(fake)).toHaveLength(1);
    expect(JSON.parse(expenseConfirms(fake)[0].body).rows).toEqual([{
      transaction_id: outgoingRow(1).transaction_id, paid_on: '2026-08-11', currency: 'EUR', amount_cents: 1090,
      payee_name: 'Colorificio Esempio', note: 'Pigmenti e tele', category: 'materials and supplies',
    }]);

    // Money in and money out are a sentence each, and the two add up to
    // the files (system_3 #12271).
    await expectSummaryAddsUp(page);
    await expect(summary(page)).toContainText('N26: read 5 rows from 2 files. Money in: 3 imported, 0 already imported, 0 skipped.');
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book, 1 not added.');
  });

  test('expenses alone: with every payment unticked, only the expense confirm is called', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1)]);
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    for (let i = 0; i < 2; i++) await checkbox(page, i).uncheck();
    await expect(page.locator('[data-test="n26-confirm"]')).toBeDisabled();
    await expect(page.locator('[data-test="n26-tick-hint"]')).toBeVisible();

    await expenseCheck(page, 0).check();
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 1 expense');
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    expect(confirmRequests(fake)).toHaveLength(0);
    // Left on its default, the category is the catch-all.
    expect(JSON.parse(expenseConfirms(fake)[0].body).rows[0].category).toBe('other');
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book.');
    await expectSummaryAddsUp(page);
  });

  // #10432: an expenses-only confirm imports no payment, and must still make
  // the page refetch, so the Book tab shows the expense without a reload.
  test('expenses alone: the added expense is on the Book tab straight away', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1)]);
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    for (let i = 0; i < 2; i++) await checkbox(page, i).uncheck();
    await expenseCheck(page, 0).check();
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book.');
    const confirmAt = fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/invoicing/expenses/import-n26/confirm');
    await expect.poll(() => fake.requests.slice(confirmAt + 1).some((r) => r.method === 'GET' && r.path === '/invoicing/expenses')).toBe(true);

    await page.getByRole('tab', { name: 'Book' }).click();
    await expect(page.locator('[data-test="book-row"]').filter({ hasText: 'Pigmenti e tele' })).toHaveCount(1);
  });

  // §3.145 Decision 2 (system_3 #10636): an import says where its rows went,
  // and the month they landed in opens.
  test('the import line names the month its rows went to, and that month opens', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1, { paid_on: '2026-06-11' })]);
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    for (let i = 0; i < 2; i++) await checkbox(page, i).uncheck();
    await expenseCheck(page, 0).check();
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book.');
    await expect(page.locator('[data-test="summary-landed"]')).toHaveText('The new transactions are in June 2026.');
    const june = page.locator('[data-test="ledger-group"][data-group="2026-06"]');
    await expect(june).toHaveAttribute('open', '');
    await expect(june.locator('[data-test="expense-row"]', { hasText: 'Pigmenti e tele' })).toBeVisible();
  });

  test('an expense already in the book has no checkbox or picker; a look-alike is flagged and starts unticked', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1, { already_imported: true }), outgoingRow(2, { possible_duplicate_of: 41 })]);
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    await expect(expenseRows(page).nth(0).locator('input[type="checkbox"]')).toHaveCount(0);
    await expect(expenseRows(page).nth(0).locator('[data-test="expense-row-imported"]')).toHaveText('Already in your expenses');
    await expect(expenseRows(page).nth(0).locator('[data-test="expense-row-category"]')).toHaveCount(0);
    await expect(expenseRows(page).nth(1).locator('[data-test="expense-row-duplicate"]')).toContainText('Same date and amount as an expense already in your book');
    await expect(expenseCheck(page, 1)).not.toBeChecked();

    // Payments already imported too: only the look-alike expense is left.
    for (let i = 0; i < 2; i++) await checkbox(page, i).uncheck();
    await expect(page.locator('[data-test="n26-confirm"]')).toBeDisabled();
  });

  test('a failed expense confirm after the payments went through says so, and Import again posts only the expenses', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1)], {
      expenseConfirmFailure: { status: 400, body: { error: { code: 'invalid_row', message: 'row 0: category is not one of your expense categories', field: 'rows', item: 1 } } },
    });
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await expenseCheck(page, 0).check();
    await page.locator('[data-test="n26-confirm"]').click();

    await expect(page.locator('[data-test="n26-error"]')).toHaveText(
      'The payments were imported, but the expenses were not. Colorificio Esempio, 11 Aug 2026: this could not be imported.');
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();
    expect(confirmRequests(fake)).toHaveLength(1);

    fake.expenseConfirmFailure = undefined;
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(confirmRequests(fake), 'the payments are not posted twice').toHaveLength(1);
    expect(expenseConfirms(fake)).toHaveLength(2);
    await expect(summary(page)).toContainText('2 imported');
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book.');
  });

  test('when the category list cannot be read, the picker still offers the catch-all', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1)], { categoriesFailure: true });
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await expenseRows(page).nth(0).locator('[data-test="expense-row-category"]').click();
    // Unread, the server's rule mirrored names the starter (#12288, c77170).
    await expect(page.getByRole('option')).toHaveText(['Other']);
  });

  test('a file with no outgoing rows shows no Expenses section and posts no expenses', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'statement.pdf']);
    await expect(page.locator('[data-test="expense-section"]')).toHaveCount(0);
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(expenseConfirms(fake)).toHaveLength(0);
    expect(fake.requests.some((r) => r.path === '/invoicing/expense-categories')).toBe(false);
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveCount(0);
  });
});

// #10567: after a failed file, the owner is told when the server's kept copy
// goes (design_agent c65231 on #10536), only when the server says one was
// kept. 23:30Z on the 18th is 00:30 on the 19th in Berlin: zir calendar day.
test.describe('#10567 N26 import — a kept copy of a failed file is named', () => {
  const KEPT = '2026-11-18T23:30:00Z';

  test('a failed file with a kept copy says until when; one without says nothing more', async ({ page }) => {
    const fake = newFake({
      parsed: {
        'kept.pdf': { filename: 'kept.pdf', error: { code: 'parse_failed', message: 'unused' }, copy_expires_at: KEPT },
        'big.pdf': { filename: 'big.pdf', error: { code: 'too_large', message: 'unused' } },
        'conferma.pdf': { filename: 'conferma.pdf', document_kind: 'n26_transfer_confirmation', candidates: [confirmation()] },
      },
    });
    await open(page, fake);
    await upload(page, ['kept.pdf', 'big.pdf', 'conferma.pdf']);
    const errors = page.locator('[data-test="n26-file-error"]');
    await expect(errors).toHaveCount(2);
    await expect(errors.nth(0)).toContainText('A copy is kept until 19 Nov 2026 so this can be fixed; only the administrator can open it.');
    await expect(errors.nth(0).locator('[data-test="n26-file-copy-kept"]')).toHaveText('A copy is kept until 19 Nov 2026 so this can be fixed; only the administrator can open it.');
    await expect(errors.nth(1).locator('[data-test="n26-file-copy-kept"]')).toHaveCount(0);
    await expect(errors.nth(1)).not.toContainText('copy');
    await expect(page.locator('[data-test="n26-file-copy-kept"]')).toHaveCount(1);
  });

  test('a file that read nothing, with a kept copy, says so after its line', async ({ page }) => {
    const fake = newFake({
      parsed: {
        'empty.pdf': { filename: 'empty.pdf', document_kind: 'n26_account_statement', copy_expires_at: KEPT },
        'conferma.pdf': { filename: 'conferma.pdf', document_kind: 'n26_transfer_confirmation', candidates: [confirmation()] },
      },
    });
    await open(page, fake);
    await upload(page, ['empty.pdf', 'conferma.pdf']);
    await expect(page.locator('[data-test="n26-file-unreadable"]')).toContainText(
      'try N26\'s CSV export of the same month instead. A copy is kept until 19 Nov 2026 so this can be fixed; only the administrator can open it.');
  });
});

// #10634: a re-import meets rows ze removed, or deleted for good, honestly
// (§3.143 Decision 6, design_agent c66225 and c66252). A removed row says it
// can be restored on Transactions; a deleted one says so; neither has a
// checkbox. The summary counts both apart from "already imported", and never
// prints a zero count.
test.describe('#10634 N26 import — removed and deleted rows are named and counted', () => {
  const REMOVED = 'Removed earlier: restore it on Transactions';

  test('a removed and a deleted payment are flagged with no checkbox, and the summary counts them apart from already imported', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].candidates = [
      statementRow(1, { already_imported: true, removed: true }),
      statementRow(2, { already_imported: true, deleted_earlier: true }),
      statementRow(3, { already_imported: true }),
      statementRow(4),
    ];
    // The payment the first row matches, removed earlier (#12289).
    fake.payments.push({ id: 11, kind: 'incoming', source: 'n26', entry: 'import', transaction_id: 'N26-in-removed', paid_on: '2026-10-02T00:00:00Z', currency: 'EUR', gross_cents: 4500, sender_name: 'Mara Esempio', sender_email: '', note: '', category: 'uncategorised', client_id: null, removed_at: '2026-11-12T10:00:00Z' });
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const rows = page.locator('[data-test="n26-row"]');
    await expect(rows.nth(0).locator('[data-test="n26-row-prior"]')).toHaveText(REMOVED);
    await expect(rows.nth(1).locator('[data-test="n26-row-prior"]')).toHaveText('Deleted earlier');
    // Neither is in zir book, so neither says "Already imported".
    for (const i of [0, 1]) await expect(rows.nth(i).locator('[data-test="n26-row-imported"]')).toHaveCount(0);
    await expect(rows.nth(2).locator('[data-test="n26-row-imported"]')).toHaveText('Already imported');
    await expect(rows.nth(2).locator('[data-test="n26-row-prior"]')).toHaveCount(0);
    for (const i of [0, 1, 2]) await expect(checkbox(page, i)).toHaveCount(0);
    await expect(checkbox(page, 3)).toBeChecked();

    await page.locator('[data-test="n26-confirm"]').click();
    const posted = JSON.parse(confirmRequests(fake)[0].body).rows;
    expect(posted.map((r: Json) => r.transaction_id)).toEqual([statementRow(4).transaction_id]);
    await expect(summary(page)).toHaveText(
      `N26: read 4 rows from 1 file: 1 imported, 1 already imported, 0 skipped · 1 removed earlier: restore it on Transactions · 1 deleted earlier.`,
    );
    await expect(page.locator('[data-test="n26-summary-removed"]')).toHaveText('1 removed earlier: restore it on Transactions');
    // D14 (system_3 #10633): "restore it on Transactions" opens the removed view.
    await page.locator('[data-test="n26-summary-removed"] [data-test="removed-link-in"]').click();
    await expect(page.locator('[data-test="removed-view"]').getByRole('heading', { name: 'Removed payments' })).toBeVisible();
    await expect(page.locator('[data-test="removed-view"] [data-test="removed-payment-row"]')).toHaveCount(1);
    await expect(page.locator('[data-test="n26-summary-deleted"]')).toHaveText('1 deleted earlier');
    await expectSummaryAddsUp(page);
  });

  test('outgoing rows matching a removed or deleted expense are flagged with no checkbox or picker, and counted on the expense sentence', async ({ page }) => {
    const fake = withOutgoing([
      outgoingRow(1, { already_imported: true, removed: true }),
      outgoingRow(2, { already_imported: true, deleted_earlier: true }),
    ]);
    // The expense the first row matches, removed earlier (#12289).
    fake.expenses = [
      { id: 41, transaction_id: 'N26-out-removed', source: 'n26', entry: 'import', paid_on: '2026-10-03T00:00:00Z', reference: 'Copyshop Esempio', payee: '', note: '', category: 'other', amount_cents: 1250, currency: 'EUR', client_id: null, removed_at: '2026-11-12T10:00:00Z', created_at: '2026-10-04T09:00:00Z' },
    ];
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    await expect(expenseRows(page).nth(0).locator('[data-test="expense-row-prior"]')).toHaveText(REMOVED);
    await expect(expenseRows(page).nth(1).locator('[data-test="expense-row-prior"]')).toHaveText('Deleted earlier');
    for (const i of [0, 1]) {
      await expect(expenseRows(page).nth(i).locator('input[type="checkbox"]')).toHaveCount(0);
      await expect(expenseRows(page).nth(i).locator('[data-test="expense-row-category"]')).toHaveCount(0);
      await expect(expenseRows(page).nth(i).locator('[data-test="expense-row-imported"]')).toHaveCount(0);
    }

    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(expenseConfirms(fake)).toHaveLength(0);
    // Expense rows are counted on the money-out sentence, never on the
    // money-in one, so each sentence adds up (§3.130; c66307), and "rows
    // read" counts both (system_3 #12271). A zero is not printed.
    await expect(summary(page)).toHaveText(
      'N26: read 4 rows from 1 file. Money in: 2 imported, 0 already imported, 0 skipped. ' +
        'Money out: 1 removed earlier: restore it on Transactions · 1 deleted earlier.',
    );
    await expect(page.locator('[data-test="n26-summary-removed"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-summary-deleted"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-summary-expenses-removed"]')).toHaveText('1 removed earlier: restore it on Transactions');
    // The expense clause opens the removed view limited to expenses (c66316).
    await page.locator('[data-test="n26-summary-expenses-removed"] [data-test="removed-link-out"]').click();
    await expect(page.locator('[data-test="removed-view"]').getByRole('heading', { name: 'Removed expenses' })).toBeVisible();
    await expect(page.locator('[data-test="removed-view"] [data-test="removed-expense-row"]')).toHaveCount(1);
    await expect(page.locator('[data-test="n26-summary-expenses-deleted"]')).toHaveText('1 deleted earlier');
    await expectSummaryAddsUp(page);
    // Restoring the last removed expense leaves its line, and the view stays
    // until Back, whichever kind it was opened for (system_3 #12289 ruling 4,
    // as #12301 amends it: design c83261 point 2).
    await page.locator('[data-test="removed-view"] [data-test="removed-select"]').click();
    await page.locator('[data-test="removed-restore"]').click();
    await expect(page.locator('[data-test="removed-view"] [data-test="removed-line"]')).toHaveCount(1);
    await expect(page.locator('[data-test="removed-view"] [data-test="removed-expense-row"]')).toHaveCount(0);
    await page.locator('[data-test="removed-back"]').click();
    await expect(page.locator('[data-test="removed-view"]')).toHaveCount(0);
  });

  test('payments and expenses flagged in one file: each sentence counts its own rows, and the payment one adds up', async ({ page }) => {
    const fake = withOutgoing([
      outgoingRow(1, { already_imported: true, removed: true }),
      outgoingRow(2, { already_imported: true, deleted_earlier: true }),
      outgoingRow(3),
    ]);
    fake.parsed['statement.pdf'].candidates = [
      statementRow(1, { already_imported: true, removed: true }),
      statementRow(2, { already_imported: true, deleted_earlier: true }),
      statementRow(3, { already_imported: true }),
      statementRow(4),
    ];
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await expenseCheck(page, 2).check();
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    // The live dogfood shape: before the fix this read "· 2 removed earlier
    // … · 2 deleted earlier" on the payment sentence, 6 accounted of 4 read.
    await expect(summary(page)).toHaveText(
      'N26: read 7 rows from 1 file. Money in: 1 imported, 1 already imported, 0 skipped · 1 removed earlier: restore it on Transactions · 1 deleted earlier. ' +
        'Money out: 1 expense added to your book · 1 removed earlier: restore it on Transactions · 1 deleted earlier.',
    );
    await expectSummaryAddsUp(page);
    // The expense sentence's counts are the response's flagged expense rows (c66309).
    const outgoing = fake.parsed['statement.pdf'].expense_candidates as Json[];
    await expect(page.locator('[data-test="n26-summary-expenses-removed"]')).toHaveText(
      `${outgoing.filter((r) => r.removed).length} removed earlier: restore it on Transactions`,
    );
    await expect(page.locator('[data-test="n26-summary-expenses-deleted"]')).toHaveText(
      `${outgoing.filter((r) => r.deleted_earlier).length} deleted earlier`,
    );
  });

  test('a row the confirm meets as removed is counted as removed earlier, not already imported', async ({ page }) => {
    const fake = newFake({ priorPayments: { [statementRow(2).transaction_id]: 'removed' } });
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await page.locator('[data-test="n26-confirm"]').click();

    await expect(summary(page)).toHaveText(
      'N26: read 2 rows from 1 file: 1 imported, 0 already imported, 0 skipped · 1 removed earlier: restore it on Transactions.',
    );
    // A zero count is never printed.
    await expect(page.locator('[data-test="n26-summary-deleted"]')).toHaveCount(0);
    await expectSummaryAddsUp(page);
  });

  test('Cancel still counts the removed and deleted rows the file carried', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].candidates = [
      statementRow(1, { already_imported: true, removed: true }),
      statementRow(2, { already_imported: true, deleted_earlier: true }),
      statementRow(3),
    ];
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await page.locator('[data-test="n26-cancel"]').click();

    expect(confirmRequests(fake)).toHaveLength(0);
    await expect(summary(page)).toHaveText(
      'N26: read 3 rows from 1 file: 0 imported, 0 already imported, 1 skipped · 1 removed earlier: restore it on Transactions · 1 deleted earlier.',
    );
    await expectSummaryAddsUp(page);
  });
});

// system_3 #11671 (A4 of #11632; §3.166, cited as #11629): the N26 review
// asks before an exit throws away a changed tick; its summary is emitted on
// every close, a discard included.
test.describe('#11671 the N26 review asks before an exit throws away a changed tick', () => {
  const review = (page: Page) => page.locator('[data-test="n26-review"]');
  const ask = (page: Page) => page.locator('[data-test="unsent-ask"]');

  test('untouched, Cancel closes at once with its summary', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'statement.pdf']);
    await page.locator('[data-test="n26-cancel"]').click();
    await expect(review(page)).toHaveCount(0);
    await expect(summary(page)).toBeVisible();
    expect(confirmRequests(fake)).toEqual([]);
  });

  test('a changed tick asks on Cancel, Esc and Back; Keep editing keeps it; Discard closes and still says what was read', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'statement.pdf']);
    const first = checkbox(page, 0);
    const was = await first.isChecked();
    await first.click();
    await page.locator('[data-test="n26-cancel"]').click();
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    expect(await first.isChecked()).toBe(!was);
    await first.focus();
    await page.keyboard.press('Escape');
    await expect(ask(page)).toBeVisible();
    await page.locator('[data-test="unsent-keep"]').click();
    await page.goBack();
    await expect(ask(page)).toBeVisible();
    await expect(page).toHaveURL(/\/member\/personal\/invoicing/);
    await page.waitForTimeout(700); // "Discard changes" waits 600 ms from when it shows (system_3 #12313).
    await page.locator('[data-test="unsent-discard"]').click();
    await expect(review(page)).toHaveCount(0);
    await expect(summary(page)).toBeVisible();
    expect(confirmRequests(fake)).toEqual([]);
  });

  test('a tick put back closes at once', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await upload(page, ['conferma.pdf', 'statement.pdf']);
    await checkbox(page, 0).click();
    await checkbox(page, 0).click();
    await page.locator('[data-test="n26-cancel"]').click();
    await expect(review(page)).toHaveCount(0);
  });
});

// --- #12321: a second press after a half-failed import sends every ticked row ---

// As aspirant-server answers it since #12300 (server PR 256): the refused
// row's 1-based position, which the line turns into its payer and day.
const EXPENSE_FAILURE = { status: 400, body: { error: { code: 'invalid_row', message: 'row 0: category is not one of your expense categories', field: 'rows', item: 1 } } };
const sentIds = (fake: Fake, i: number) => (JSON.parse(confirmRequests(fake)[i].body).rows as Json[]).map((r) => r.transaction_id);
const rowSent = (page: Page, i: number) => page.locator('[data-test="n26-row"]').nth(i).locator('[data-test="n26-row-sent"]');

test.describe('#12321 N26 import — a second press sends what the button names', () => {
  test('payments ticked after a failed expenses-only press are sent, and the line adds up', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1)], { expenseConfirmFailure: EXPENSE_FAILURE });
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    for (let i = 0; i < 2; i++) await checkbox(page, i).uncheck();
    await expenseCheck(page, 0).check();
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 1 expense');
    await page.locator('[data-test="n26-confirm"]').click();

    // No payment was ticked, so the line names only the expenses.
    await expect(page.locator('[data-test="n26-error"]')).toHaveText(
      'The expenses were not imported. Colorificio Esempio, 11 Aug 2026: this could not be imported.');
    expect(confirmRequests(fake)).toHaveLength(0);

    // A changed tick clears the first press's line.
    for (let i = 0; i < 2; i++) await checkbox(page, i).check();
    await expect(page.locator('[data-test="n26-error"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 2 payments and 1 expense');

    fake.expenseConfirmFailure = undefined;
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(confirmRequests(fake)).toHaveLength(1);
    expect(sentIds(fake, 0)).toEqual([statementRow(1).transaction_id, statementRow(2).transaction_id]);
    expect(expenseConfirms(fake)).toHaveLength(2);
    await expect(summary(page)).toContainText('2 imported');
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveText('Money out: 1 expense added to your book.');
    await expectSummaryAddsUp(page);
  });

  test('a payment the first press imported reads "Imported." with no checkbox, and is not counted or sent again', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1)], { expenseConfirmFailure: EXPENSE_FAILURE });
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await checkbox(page, 1).uncheck();
    await expenseCheck(page, 0).check();
    await page.locator('[data-test="n26-confirm"]').click();

    await expect(page.locator('[data-test="n26-error"]')).toHaveText(
      'The payments were imported, but the expenses were not. Colorificio Esempio, 11 Aug 2026: this could not be imported.');
    await expect(rowSent(page, 0)).toHaveText('Imported.');
    await expect(checkbox(page, 0)).toHaveCount(0);
    await expect(rowSent(page, 1)).toHaveCount(0);
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 1 expense');

    await checkbox(page, 1).check();
    await expect(page.locator('[data-test="n26-error"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveText('Import 1 payment and 1 expense');

    fake.expenseConfirmFailure = undefined;
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(confirmRequests(fake)).toHaveLength(2);
    expect(sentIds(fake, 0)).toEqual([statementRow(1).transaction_id]);
    expect(sentIds(fake, 1), 'the imported row is not sent twice').toEqual([statementRow(2).transaction_id]);
    expect(fake.payments.filter((p) => p.source === 'n26')).toHaveLength(2);
    await expect(summary(page)).toContainText('2 imported, 0 already imported, 0 skipped');
    await expectSummaryAddsUp(page);
  });

  test('closed after a half-failed press, the line counts the payment that went in', async ({ page }) => {
    const fake = withOutgoing([outgoingRow(1)], { expenseConfirmFailure: EXPENSE_FAILURE });
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await checkbox(page, 1).uncheck();
    await expenseCheck(page, 0).check();
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(rowSent(page, 0)).toHaveText('Imported.');

    // Ticked after the press and never sent: it is skipped, not imported.
    await checkbox(page, 1).check();
    await page.locator('[data-test="n26-cancel"]').click();
    await page.waitForTimeout(700); // "Discard changes" waits 600 ms from when it shows (system_3 #12313).
    await page.locator('[data-test="unsent-discard"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    await expect(summary(page)).toContainText('1 imported, 0 already imported, 1 skipped');
    // The expense the refused press sent was not added (#12271 review point 3).
    await expect(page.locator('[data-test="n26-summary-expenses"]')).toHaveText('Money out: 1 not added.');
    await expectSummaryAddsUp(page);
  });
});

// system_3 #12271 (the #11498 review's C3-17): "read N rows" is every data row
// of the files picked, and the line accounts for each of them. The parse
// answer below is the one a 29-row CSV export gets (the review's invented
// walk file): 17 payments in, 8 rows of money out, 1 transfer from PayPal,
// 2 moves to and from Spaces, and 1 row of 0.00.
const twentyNine = (): Json => ({
  filename: 'export.csv',
  document_kind: 'n26_csv_export',
  candidates: Array.from({ length: 17 }, (_, i) => confirmation({
    document_kind: 'n26_csv_export',
    transaction_id: `csv-in-000000000000000000${String(i + 1).padStart(2, '0')}`,
    paid_on: `2026-09-${String(i + 1).padStart(2, '0')}`,
    gross_cents: 1000 * (i + 1),
    net_cents: 1000 * (i + 1),
    sender_name: i % 2 ? 'Ada Muster' : 'Luca Beispiel',
    note: `Auftrag ${i + 1}`,
  })),
  expense_candidates: Array.from({ length: 8 }, (_, i) => outgoingRow(1, {
    transaction_id: `csv-out-00000000000000000${i + 1}`,
    paid_on: `2026-09-2${i + 1}`,
    amount_cents: 500 + i,
  })),
  skipped: { paypal_transfer: 1, space_transfer: 2, zero_amount: 1 },
});

test.describe('#12271 N26 import — the line adds up to every row of the file', () => {
  const LEFT_OUT =
    '1 transfer from PayPal left out (its payments come in through PayPal), ' +
    '2 moves between your account and your Spaces left out (your own money), 1 row of €0.00 left out.';
  const uploadCsv = async (page: Page) => {
    await openWaysIn(page);
    await page.locator('[data-test="n26-file-input"]').setInputFiles([csv('export.csv')]);
    await expect(page.locator('[data-test="n26-review"]')).toBeVisible();
  };

  test('a 29-row export: money in, money out and the rows left out add up to 29', async ({ page }) => {
    const fake = newFake({ parsed: { 'export.csv': twentyNine() } });
    await open(page, fake);
    await uploadCsv(page);
    for (let i = 0; i < 7; i++) await expenseCheck(page, i).check();
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    await expect(summary(page)).toHaveText(
      'N26: read 29 rows from 1 file. Money in: 17 imported, 0 already imported, 0 skipped. ' +
        `Money out: 7 expenses added to your book, 1 not added. ${LEFT_OUT}`,
    );
    await expectSummaryAddsUp(page);
  });

  test('dismissed without importing, every row is still accounted for', async ({ page }) => {
    const fake = newFake({ parsed: { 'export.csv': twentyNine() } });
    await open(page, fake);
    await uploadCsv(page);
    await page.locator('[data-test="n26-cancel"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    expect(confirmRequests(fake)).toHaveLength(0);
    expect(expenseConfirms(fake)).toHaveLength(0);

    await expect(summary(page)).toHaveText(
      `N26: read 29 rows from 1 file. Money in: 0 imported, 0 already imported, 17 skipped. Money out: 8 not added. ${LEFT_OUT}`,
    );
    await expectSummaryAddsUp(page);
  });

  test('money out only: no money-in sentence, and the rows left out follow', async ({ page }) => {
    const fake = newFake({
      parsed: {
        'export.csv': { ...twentyNine(), candidates: [], expense_candidates: [outgoingRow(1), outgoingRow(2, { already_imported: true }), outgoingRow(3)], skipped: { zero_amount: 2 } },
      },
    });
    await open(page, fake);
    await uploadCsv(page);
    await expenseCheck(page, 0).check();
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    await expect(summary(page)).toHaveText(
      'N26: read 5 rows from 1 file. Money out: 1 expense added to your book, 1 already in your expenses, 1 not added. 2 rows of €0.00 left out.',
    );
    await expect(page.locator('[data-test="n26-summary-in"]')).toHaveCount(0);
    await expectSummaryAddsUp(page);
  });

  test('neither: a statement whose only row is 0.00 reads it, and is not called empty', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'] = { filename: 'statement.pdf', document_kind: 'n26_account_statement', candidates: [], skipped: { zero_amount: 1 } };
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await page.locator('[data-test="n26-close"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    await expect(summary(page)).toHaveText('N26: read 1 row from 1 file: 0 imported, 0 already imported, 0 skipped, 1 row of €0.00 left out.');
    await expect(page.locator('[data-test="n26-summary-unreadable"]')).toHaveCount(0);
    await expectSummaryAddsUp(page);
  });

  test('a look-alike ze ticks is imported; one left unticked is counted apart from zir skips', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'].candidates = [
      statementRow(1, { possible_duplicate_of: 10 }),
      statementRow(2, { possible_duplicate_of: 10 }),
      statementRow(3),
      statementRow(4),
    ];
    await open(page, fake);
    await upload(page, ['statement.pdf']);
    await checkbox(page, 0).check();
    await checkbox(page, 3).uncheck();
    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();

    await expect(summary(page)).toHaveText(
      'N26: read 4 rows from 1 file: 2 imported, 0 already imported, 1 skipped, 1 looked like a payment already in your book and was not imported.',
    );
    await expectSummaryAddsUp(page);
  });
});

// A row of 0.00 is the third kind of left-out row: each file names it in the
// muted line's form and place, after PayPal and Spaces, and the footer names
// it when nothing is left to import because of it (system_3 #12388, §3.130
// Decision 1).
test.describe('#12388 N26 import dialog — a file names its rows of €0.00', () => {
  test('a statement whose only row is 0.00 says so, is not called empty, and the footer names the rule', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'] = { filename: 'statement.pdf', document_kind: 'n26_account_statement', candidates: [], skipped: { zero_amount: 1 } };
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const file = page.locator('[data-test="n26-file"]').nth(0);
    await expect(file.locator('[data-test="n26-file-zero-amount"]')).toHaveText('1 row of €0.00 left out: it moved no money.');
    await expect(file.locator('[data-test="n26-file-zero-amount"]')).toHaveClass(/n26-file__none/);
    await expect(file.locator('[data-test="n26-file-zero-amount"]')).not.toHaveAttribute('role', 'alert');
    await expect(file.locator('[data-test="n26-file-empty"]')).toHaveCount(0);
    await expect(file.locator('[data-test="n26-file-unreadable"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-confirm"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-nothing"]')).toHaveText('Nothing to import: every row read is a row of €0.00.');

    await page.locator('[data-test="n26-close"]').click();
    expect(confirmRequests(fake)).toHaveLength(0);
    await expect(summary(page)).toHaveText('N26: read 1 row from 1 file: 0 imported, 0 already imported, 0 skipped, 1 row of €0.00 left out.');
  });

  test('a file with a payment and two rows of 0.00 lists the payment and names the rows after it', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'] = {
      filename: 'statement.pdf',
      document_kind: 'n26_account_statement',
      candidates: [statementRow(1)],
      skipped: { zero_amount: 2 },
    };
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const file = page.locator('[data-test="n26-file"]').nth(0);
    await expect(file.locator('[data-test="n26-row"]')).toHaveCount(1);
    await expect(file.locator('[data-test="n26-file-zero-amount"]')).toHaveText('2 rows of €0.00 left out: they moved no money.');
    await expect(file.locator('[data-test="n26-file-empty"]')).toHaveCount(0);
    await expect(page.locator('[data-test="n26-nothing"]')).toHaveCount(0);

    await page.locator('[data-test="n26-confirm"]').click();
    await expect(page.locator('[data-test="n26-review"]')).toBeHidden();
    await expect(summary(page)).toHaveText('N26: read 3 rows from 1 file: 1 imported, 0 already imported, 0 skipped, 2 rows of €0.00 left out.');
    await expectSummaryAddsUp(page);
  });

  test('all three kinds left out: one line each, in order, and the footer names each kind', async ({ page }) => {
    const fake = newFake();
    fake.parsed['statement.pdf'] = {
      filename: 'statement.pdf',
      document_kind: 'n26_account_statement',
      candidates: [],
      skipped: { paypal_transfer: 1, space_transfer: 2, zero_amount: 1 },
    };
    await open(page, fake);
    await upload(page, ['statement.pdf']);

    const file = page.locator('[data-test="n26-file"]').nth(0);
    await expect(file.locator('.n26-file__none')).toHaveText([
      '1 transfer from PayPal left out: its payments come in through your PayPal import.',
      '2 moves between your account and your Spaces left out: they are your own money, not payments or expenses.',
      '1 row of €0.00 left out: it moved no money.',
    ]);
    await expect(page.locator('[data-test="n26-nothing"]')).toHaveText(
      'Nothing to import: every row read is a transfer from PayPal, a move between your account and your Spaces or a row of €0.00.',
    );
  });

  test('a row of 0.00 beside a transfer from PayPal: the footer names both', async ({ page }) => {
    const fake = newFake();
    fake.parsed['paypal.pdf'] = { filename: 'paypal.pdf', document_kind: 'n26_transfer_confirmation', skipped: { paypal_transfer: 1, zero_amount: 1 } };
    await open(page, fake);
    await upload(page, ['paypal.pdf']);

    await expect(page.locator('[data-test="n26-nothing"]')).toHaveText('Nothing to import: every row read is a transfer from PayPal or a row of €0.00.');
  });
});

// system_3 #12287 ruling 8: the review's bare tick boxes have a 44x44 area on
// a phone, payments and expenses alike. The expense rows are the section
// "Add PayPal expenses" shows as well (ExpenseCandidatesSection).
test.describe('#12287 the N26 review tick areas on a phone', () => {
  for (const width of [390, 360]) {
    test(`at ${width}px a tap anywhere in a row's 44x44 area ticks it`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page, withOutgoing([outgoingRow(1)]));
      await upload(page, ['conferma.pdf', 'statement.pdf']);
      const pay = page.locator('[data-test="n26-row"]').filter({ has: page.locator('input[type="checkbox"]') }).first();
      await expectTickArea(page, pay);
      await expectTickArea(page, expenseRows(page).first());
      expect(await noSideScroll(page)).toBe(true);
    });
  }
});
