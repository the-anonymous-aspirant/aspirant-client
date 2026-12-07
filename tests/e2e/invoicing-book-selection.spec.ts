import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { pastDeaf, pressTwice } from './helpers/armedPress';
import { expectInkReads, expectRefusalReads } from './helpers/refusalInk';

/** What the Book counts (design §3.143 Decisions 7 and 8, system_3
 *  #10555-D1 / #10635): the Book counts the categories in zir selection,
 *  says so in one line, and lets zir change it and save it as a preset.
 *  Transactions flags the rows it leaves out. The fake keeps the selection
 *  and presets in memory and applies the server's rules
 *  (aspirant-server `invoicing_book_selection.go`): Private never counts,
 *  `expense_all` only on Work only unchanged, and a deleted preset leaves
 *  the selection with no preset. A catch-all /api/ → 404 is registered
 *  first, so nothing reaches a live server. */

type Json = Record<string, any>;

const EXPENSE_CATEGORIES = [
  'materials and supplies', 'studio rent and energy', 'insurance and fees', 'advertising',
  'travel', 'office and postage', 'phone and internet', 'advice', 'training', 'other', 'Private',
];
const COUNTABLE = EXPENSE_CATEGORIES.filter((c) => c !== 'Private');

interface Counting { income: string[]; expense_all: boolean; expense: string[] }
interface Preset extends Counting { id: string; name: string; builtin: boolean }

interface Fake {
  payments: Json[];
  expenses: Json[];
  selection: Counting & { preset: string };
  presets: Preset[];
  nextPresetId: number;
  requests: Array<{ method: string; path: string; body: string }>;
  /** The expense categories' read answers this status instead (#12283). */
  categoriesStatus?: number;
}

const WORK_ONLY: Preset = { id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] };

const payment = (id: number, over: Json = {}) => ({
  id, kind: 'incoming', entry: 'manual', source: 'manual', transaction_id: `M-${id}`,
  method: 'bank_transfer', reference: '', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR',
  gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: '', note: 'Wandbild Juli',
  category: 'paid_work', client_id: 1, on_invoice: false, ...over,
});

const expense = (id: number, over: Json = {}) => ({
  id, source: 'manual', transaction_id: `M-e${id}`, paid_on: '2026-07-20T00:00:00Z',
  currency: 'EUR', amount_cents: 4599, note: 'Guitar strings', category: 'materials and supplies',
  client_id: null, entry: 'manual', reference: '', ...over,
});

function newFake(over: Partial<Fake> = {}): Fake {
  return {
    payments: [],
    expenses: [],
    selection: { preset: 'work_only', income: ['paid_work'], expense_all: true, expense: [] },
    presets: [],
    nextPresetId: 7,
    requests: [],
    ...over,
  };
}

const sorted = (xs: string[]) => [...xs].sort();
const same = (a: Counting, b: Counting) =>
  a.expense_all === b.expense_all &&
  JSON.stringify(sorted(a.income)) === JSON.stringify(sorted(b.income)) &&
  JSON.stringify(a.expense_all ? [] : sorted(a.expense)) === JSON.stringify(b.expense_all ? [] : sorted(b.expense));

function view(fake: Fake): Json {
  const presets = [WORK_ONLY, ...fake.presets];
  const p = presets.find((x) => x.id === fake.selection.preset);
  return { selection: { ...fake.selection, changed: p ? !same(p, fake.selection) : false }, presets };
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// The server's refusals, in its order (checkBookCounting, workOnlyRule).
// The server's refusal of a counting, by its code (system_3 #12300).
function refuse(c: Counting, preset: boolean): { code: string; message: string } | null {
  if (c.expense.some((e) => e.toLowerCase() === 'private')) return { code: 'private_never_counts', message: 'Private expenses never count' };
  if (c.expense_all && (preset || !same(c, WORK_ONLY))) return { code: 'invalid_field', message: 'only Work only counts every expense category; list the categories that count' };
  if (c.expense_all && c.expense.length) return { code: 'invalid_field', message: 'expense must be empty when expense_all is true' };
  return null;
}

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    const body = req.postData() || '';
    fake.requests.push({ method, path, body });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses });
    if (path === '/invoicing/payments/removed' || path === '/invoicing/expenses/removed') return json(route, 200, { payments: [], expenses: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/payer-candidates') return json(route, 200, { candidates: [] });
    if (path === '/invoicing/expense-categories' && method === 'GET') {
      if (fake.categoriesStatus) return json(route, fake.categoriesStatus, { error: { code: 'internal', message: 'categories unreadable' } });
      return json(route, 200, { categories: EXPENSE_CATEGORIES.map((name, i) => ({ id: i + 1, name, counts_as: name, builtin: true, created_at: '2026-01-01T00:00:00Z' })) });
    }
    const edit = path.match(/^\/invoicing\/(payments|expenses)\/(\d+)$/);
    if (edit && method === 'PATCH') {
      const list = edit[1] as 'payments' | 'expenses';
      const row = fake[list].find((x) => x.id === Number(edit[2]));
      if (!row) return json(route, 404, { error: { code: 'not_found', message: 'no such row' } });
      Object.assign(row, JSON.parse(body || '{}'));
      return json(route, 200, { [list === 'payments' ? 'payment' : 'expense']: row });
    }
    if (path === '/invoicing/book/selection' && method === 'GET') return json(route, 200, view(fake));
    if (path === '/invoicing/book/selection' && method === 'PUT') {
      const b = JSON.parse(body);
      const why = refuse(b, false);
      if (why) return json(route, 400, { error: why });
      fake.selection = { preset: b.preset || '', income: b.income, expense_all: b.expense_all, expense: b.expense };
      return json(route, 200, view(fake));
    }
    if (path === '/invoicing/book/presets' && method === 'POST') {
      const b = JSON.parse(body);
      const why = refuse(b, true);
      if (why) return json(route, 400, { error: why });
      const name = String(b.name).trim();
      // The server's limit (aspirant-server maxBookPresetNameRunes), counted
      // in characters (system_3 #12304).
      if ([...name].length > 60) {
        return json(route, 400, { error: { code: 'too_long', field: 'name', limit: 60, message: 'the name is one line of at most 60 characters' } });
      }
      if (name.toLowerCase() === WORK_ONLY.name.toLowerCase()) {
        return json(route, 409, { error: { code: 'builtin_preset_name', field: 'name', message: `"${WORK_ONLY.name}" is the built-in preset's name` } });
      }
      if (fake.presets.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
        return json(route, 409, { error: { code: 'duplicate_preset', field: 'name', message: `a preset named "${name}" already exists` } });
      }
      const preset: Preset = { id: String(fake.nextPresetId), name, builtin: false, income: b.income, expense_all: false, expense: b.expense };
      fake.nextPresetId += 1;
      fake.presets.push(preset);
      return json(route, 201, { ...view(fake), preset });
    }
    const one = path.match(/^\/invoicing\/book\/presets\/([^/]+)$/);
    if (one && one[1] === 'work_only') return json(route, 409, { error: { code: 'builtin_preset', message: 'Work only is built in and cannot be changed or deleted' } });
    if (one && method === 'PUT') {
      const b = JSON.parse(body);
      const why = refuse(b, true);
      if (why) return json(route, 400, { error: why });
      const preset = fake.presets.find((p) => p.id === one[1])!;
      Object.assign(preset, { income: b.income, expense_all: false, expense: b.expense });
      return json(route, 200, { ...view(fake), preset });
    }
    if (one && method === 'DELETE') {
      fake.presets = fake.presets.filter((p) => p.id !== one[1]);
      if (fake.selection.preset === one[1]) fake.selection.preset = '';
      return json(route, 200, { ...view(fake), deleted: one[1] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function load(page: Page, fake: Fake): Promise<void> {
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
}

async function showBook(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Book' }).click();
  await expect(page.locator('[data-test="book-panel"]')).toBeVisible();
}

async function showTransactions(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Transactions' }).click();
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

// Opens "Change what counts" and waits for zir expense categories, which
// the ticks wait for.
async function openChange(page: Page): Promise<Locator> {
  const change = page.locator('[data-test="book-change"]');
  await change.locator('summary').click();
  await expect(change.locator('[data-test="book-tick-in-gift"] input')).toBeEnabled();
  return change;
}

const bookRows = (page: Page) => page.locator('[data-test="book-row"]:visible');
const countingLine = (page: Page) => page.locator('[data-test="book-counting-line"]');
const txRow = (page: Page, txn: string) => page.locator(`[data-txn="${txn}"]:visible`);
const lastPut = (fake: Fake) => {
  const put = [...fake.requests].reverse().find((r) => r.method === 'PUT' && r.path === '/invoicing/book/selection');
  return put ? JSON.parse(put.body) : null;
};

test.describe('#10635 the Book counts what ze chose', () => {
  test('under Work only, Gift and Private are left out of the Book and flagged on Transactions', async ({ page }) => {
    const fake = newFake({
      payments: [payment(1), payment(2, { category: 'gift', note: 'Birthday', sender_name: 'Aunt Ada', gross_cents: 5000 })],
      expenses: [expense(101), expense(102, { category: 'Private', note: 'Groceries', amount_cents: 2000 })],
    });
    await load(page, fake);

    await expect(txRow(page, 'M-2').locator('[data-test="row-not-in-book"]')).toHaveText('Not in the Book');
    await expect(txRow(page, 'M-e102').locator('[data-test="row-not-in-book"]')).toHaveText('Not in the Book');
    await expect(txRow(page, 'M-1').locator('[data-test="row-not-in-book"]')).toHaveCount(0);
    await expect(txRow(page, 'M-e101').locator('[data-test="row-not-in-book"]')).toHaveCount(0);

    await showBook(page);
    await expect(countingLine(page)).toHaveText('Counting with Work only: payments marked Paid work, and every expense except Private.');
    await expect(page.locator('[data-test="book-report-caption"]')).toHaveText('The entries counted with Work only, by month and category');
    await expect(bookRows(page)).toHaveCount(2);
    await expect(page.locator('[data-test="book-panel"]')).not.toContainText('Birthday');
    await expect(page.locator('[data-test="book-panel"]')).not.toContainText('Groceries');
    await expect(page.locator('[data-test="month-head"]')).toContainText('In €350.00');
    await expect(page.locator('[data-test="month-head"]')).toContainText('Out €45.99');
  });

  test('Uncategorised payments are named, and "Review them" opens Transactions on In and Uncategorised', async ({ page }) => {
    const fake = newFake({
      payments: [payment(1), payment(3, { category: 'uncategorised', note: 'Unknown transfer', sender_name: 'Max Muster', gross_cents: 1200 })],
      expenses: [expense(101)],
    });
    await load(page, fake);
    await showBook(page);

    await expect(page.locator('[data-test="book-uncategorised"]')).toHaveText('1 payment is still Uncategorised and not counted.');
    // system_3 #12299 ruling 5: the ghost button in the muted line keeps its
    // own ink (it took the line's alpha, 4.06:1 on the light page).
    await expectInkReads(page.locator('[data-test="book-review-uncategorised"]'), '"Review them" in the counting line');
    await page.locator('[data-test="book-review-uncategorised"]').click();

    await expect(page.getByRole('tab', { name: 'Transactions' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-test="category-filter"]')).toContainText('Uncategorised');
    await expect(txRow(page, 'M-3')).toBeVisible();
    await expect(txRow(page, 'M-1')).toHaveCount(0);
    await expect(txRow(page, 'M-e101')).toHaveCount(0);
  });

  test('ticking Gift counts it at once, reads "(changed)", and sends the expense categories as a list', async ({ page }) => {
    const fake = newFake({
      payments: [payment(1), payment(2, { category: 'gift', note: 'Birthday', sender_name: 'Aunt Ada', gross_cents: 5000 })],
      expenses: [expense(101)],
    });
    await load(page, fake);
    await showBook(page);
    await expect(bookRows(page)).toHaveCount(2);

    const change = await openChange(page);
    await expect(change.locator('[data-test="book-tick-in-paid_work"] input')).toBeChecked();
    await expect(change.locator('[data-test="book-tick-in-gift"] input')).not.toBeChecked();
    await change.locator('[data-test="book-tick-in-gift"]').click();

    await expect(bookRows(page)).toHaveCount(3);
    await expect(page.locator('[data-test="book-panel"]')).toContainText('Birthday');
    await expect(page.locator('[data-test="month-head"]')).toContainText('In €400.00');
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Work only (changed)');
    // One tick of Gift: the expense half counts, it does not list (#12283 ruling 4).
    await expect(countingLine(page)).toHaveText('Counting with Work only (changed): payments marked Paid work or Gift, and 10 of your 11 expense categories (all but Private).');
    expect(lastPut(fake)).toEqual({ preset: 'work_only', income: ['paid_work', 'gift'], expense_all: false, expense: COUNTABLE });

    // Transactions reads the same selection: the Gift row is counted now.
    await showTransactions(page);
    await expect(txRow(page, 'M-2')).toBeVisible();
    await expect(txRow(page, 'M-2').locator('[data-test="row-not-in-book"]')).toHaveCount(0);
  });

  test('saving "Jobcenter" makes it the selection, and a reload keeps it', async ({ page }) => {
    const fake = newFake({
      payments: [payment(1), payment(2, { category: 'gift', note: 'Birthday', sender_name: 'Aunt Ada', gross_cents: 5000 })],
      expenses: [expense(101)],
    });
    await load(page, fake);
    await showBook(page);
    const change = await openChange(page);
    await change.locator('[data-test="book-tick-in-gift"]').click();
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Work only (changed)');

    await change.locator('[data-test="book-save-preset"]').click();
    const dialog = page.getByRole('dialog', { name: 'Save as preset' });
    await dialog.locator('[data-test="book-preset-name"]').fill('Jobcenter');
    await dialog.locator('[data-test="book-preset-confirm"]').click();
    await expect(dialog).toBeHidden();

    const create = fake.requests.find((r) => r.method === 'POST' && r.path === '/invoicing/book/presets');
    expect(JSON.parse(create!.body)).toEqual({ name: 'Jobcenter', income: ['paid_work', 'gift'], expense_all: false, expense: COUNTABLE });
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Jobcenter');
    await expect(page.locator('[data-test="book-report-caption"]')).toHaveText('The entries counted with Jobcenter, by month and category');

    await page.reload();
    await dismissMobileSidebarIfPresent(page);
    await showBook(page);
    await expect(countingLine(page)).toHaveText('Counting with Jobcenter: payments marked Paid work or Gift, and 10 of your 11 expense categories (all but Private).');
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Jobcenter');
    await expect(bookRows(page)).toHaveCount(3);
    await expect(page.locator('[data-test="month-head"]')).toContainText('In €400.00');
  });

  // system_3 #12299: a refusal that is not about the name stands in the
  // preset dialog's panel, in the on-dark ink.
  test('a refused preset save says why in the dialog, readable in both themes', async ({ page }) => {
    const fake = newFake({
      payments: [payment(1), payment(2, { category: 'gift', note: 'Birthday', sender_name: 'Aunt Ada', gross_cents: 5000 })],
      expenses: [expense(101)],
    });
    await load(page, fake);
    await page.route(/\/api\/invoicing\/book\/presets$/, (route) =>
      route.request().method() === 'POST'
        ? json(route, 500, { error: { code: 'internal', message: 'internal error' } })
        : route.fallback());
    await showBook(page);
    const change = await openChange(page);
    await change.locator('[data-test="book-tick-in-gift"]').click();
    await change.locator('[data-test="book-save-preset"]').click();
    const dialog = page.getByRole('dialog', { name: 'Save as preset' });
    await dialog.locator('[data-test="book-preset-name"]').fill('Jobcenter');
    await dialog.locator('[data-test="book-preset-confirm"]').click();
    await expectRefusalReads(dialog.locator('[data-test="book-preset-error"]'), 'BookPanel: the preset dialog');
  });

  test('Work only cannot be updated or deleted, and Private is never offered', async ({ page }) => {
    const fake = newFake({ payments: [payment(1)], expenses: [expense(101)] });
    await load(page, fake);
    await showBook(page);
    const change = await openChange(page);

    await expect(change.locator('[data-test="book-update-preset"]')).toHaveCount(0);
    await expect(change.locator('[data-test="book-delete-preset"]')).toHaveCount(0);
    const ticksOut = change.locator('[data-test="book-tick-out"]');
    await expect(ticksOut).toHaveCount(COUNTABLE.length);
    await expect(change.locator('[data-test="book-tick-out"][data-category="Private"]')).toHaveCount(0);
    await expect(change.locator('[data-test="book-ticks-out"]')).toContainText('Private expenses never count.');
  });

  test('zir own preset updates once changed, and its delete arms first', async ({ page }) => {
    const jobcenter: Preset = { id: '7', name: 'Jobcenter', builtin: false, income: ['paid_work', 'gift'], expense_all: false, expense: COUNTABLE };
    const fake = newFake({
      payments: [payment(1)],
      expenses: [expense(101)],
      presets: [jobcenter],
      selection: { preset: '7', income: ['paid_work', 'gift'], expense_all: false, expense: COUNTABLE },
      nextPresetId: 8,
    });
    await load(page, fake);
    await showBook(page);
    const change = await openChange(page);

    const update = change.locator('[data-test="book-update-preset"]');
    await expect(update).toHaveText('Update “Jobcenter”');
    await expect(update).toBeDisabled();
    await change.locator('[data-test="book-tick-in-loan"]').click();
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Jobcenter (changed)');
    await expect(update).toBeEnabled();
    await update.click();
    await expect(page.locator('[data-test="book-preset"]')).not.toContainText('(changed)');
    expect(fake.presets[0].income).toEqual(['paid_work', 'gift', 'loan']);

    const del = change.locator('[data-test="book-delete-preset"]');
    await del.click();
    await expect(del).toHaveText('Delete “Jobcenter”');
    expect(fake.requests.some((r) => r.method === 'DELETE')).toBe(false);
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await del.click();
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Custom');
    expect(fake.presets).toHaveLength(0);
    // Custom has no preset to go back to (#12283, after review 5).
    await expect(change.locator('[data-test="book-preset-reset"]')).toHaveCount(0);
  });

  test('a row leaves the Book when its edit dialog moves it to an uncounted category', async ({ page }) => {
    const fake = newFake({ payments: [payment(1)], expenses: [] });
    await load(page, fake);
    await showBook(page);
    await expect(bookRows(page)).toHaveCount(1);

    const row = bookRows(page).first();
    const narrow = await page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);
    if (narrow) await row.locator('[data-test="book-card-who"]').click();
    else await row.locator('[data-test="book-row-edit"]').click();
    const dialog = page.getByRole('dialog', { name: 'Edit payment' });
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-test="edit-category"]').click();
    await page.getByRole('option', { name: 'Gift', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();

    await expect(bookRows(page)).toHaveCount(0);
    await expect(page.locator('[data-test="book-empty"]')).toBeVisible();
  });

  test('with nothing counted, the empty state says what would appear', async ({ page }) => {
    const fake = newFake({ payments: [payment(2, { category: 'gift' })] });
    await load(page, fake);
    await showBook(page);
    const empty = page.locator('[data-test="book-empty"]');
    await expect(empty).toContainText('Nothing counted yet');
    await expect(empty).toContainText('Payments and expenses in the categories you count appear here, by month.');
    // The counting line still says what counts, so ze can change it.
    await expect(countingLine(page)).toBeVisible();
  });
});

/** system_3 #12283 (design_agent's spec, its review and its reconciliation):
 *  the tab's counting line counts once more than three expense categories
 *  are ticked, and names what is left out when that is three or fewer; until
 *  zir categories are read it lists, as the PDF always does. A changed
 *  selection goes back by a named button. With no box ticked, the empty state
 *  says where to tick. */
test.describe('#12283 the counting line counts, Reset is named, and nothing ticked says so', () => {
  const custom = (id: string, name: string, expense: string[], income = ['paid_work']): Preset => ({ id, name, builtin: false, income, expense_all: false, expense });
  const seven = COUNTABLE.slice(0, 7);

  test('seven of eleven ticked: a count, not a list', async ({ page }) => {
    const fake = newFake({ payments: [payment(1)], expenses: [expense(101)], presets: [custom('7', 'Seven', seven)], selection: { preset: '7', income: ['paid_work'], expense_all: false, expense: seven } });
    await load(page, fake);
    await showBook(page);
    await expect(countingLine(page)).toHaveText('Counting with Seven: payments marked Paid work, and 7 of your 11 expense categories.');
  });

  test('two left out are named; two ticked are named', async ({ page }) => {
    const eight = COUNTABLE.filter((c) => c !== 'travel' && c !== 'advice');
    const fake = newFake({ payments: [payment(1)], expenses: [expense(101)], presets: [custom('7', 'Most', eight)], selection: { preset: '7', income: ['paid_work'], expense_all: false, expense: eight } });
    await load(page, fake);
    await showBook(page);
    await expect(countingLine(page)).toHaveText('Counting with Most: payments marked Paid work, and 8 of your 11 expense categories (all but Advice, Travel and Private).');

    fake.presets.push(custom('8', 'Two', ['travel', 'advertising']));
    fake.selection = { preset: '8', income: ['paid_work'], expense_all: false, expense: ['travel', 'advertising'] };
    await page.reload();
    await dismissMobileSidebarIfPresent(page);
    await showBook(page);
    await expect(countingLine(page)).toHaveText('Counting with Two: payments marked Paid work, and expenses marked Advertising or Travel.');
  });

  test('until zir categories are read, the line lists; the PDF always lists', async ({ page }) => {
    const fake = newFake({ payments: [payment(1)], expenses: [expense(101)], presets: [custom('7', 'Seven', seven)], selection: { preset: '7', income: ['paid_work'], expense_all: false, expense: seven }, categoriesStatus: 500 });
    await load(page, fake);
    await showBook(page);
    // Starters show with their capital, in the one order (#12288).
    const shown = [...seven].sort((a, b) => a.localeCompare(b)).map((c) => c.charAt(0).toUpperCase() + c.slice(1));
    const listed = `Counting with Seven: payments marked Paid work, and expenses marked ${shown.slice(0, -1).join(', ')} or ${shown.slice(-1)[0]}.`;
    await expect(countingLine(page)).toHaveText(listed);

    // Read: the tab counts, and the PDF still names every counted category.
    fake.categoriesStatus = undefined;
    await page.reload();
    await dismissMobileSidebarIfPresent(page);
    await showBook(page);
    await expect(countingLine(page)).toHaveText('Counting with Seven: payments marked Paid work, and 7 of your 11 expense categories.');
    await page.evaluate(() => {
      document.addEventListener('book-pdf', (e) => { (window as any).__bookPdf = JSON.stringify((e as CustomEvent).detail); }, { once: true });
    });
    const done = page.waitForEvent('download');
    await page.locator('[data-test="book-pdf"]').click();
    await done;
    const detail = JSON.parse(await page.evaluate(() => (window as any).__bookPdf));
    // The file names them in its own German words, in German order
    // (§3.178 Decision 6, system_3 #12415).
    expect(detail.doc.content[1].text).toBe('Gezählt mit Seven: bei den Einnahmen Zahlungen der Kategorie Bezahlte Arbeit, bei den Ausgaben die Kategorien Bürobedarf und Porto, Material und Zubehör, Reisekosten, Studiomiete und Energie, Telefon und Internet, Versicherungen und Beiträge oder Werbung.');
  });

  test('"Reset to Work only" sits beside the select while changed, and puts the preset back', async ({ page }) => {
    const fake = newFake({ payments: [payment(1), payment(2, { category: 'gift', note: 'Birthday', gross_cents: 5000 })], expenses: [expense(101)], presets: [custom('7', 'Seven', seven)] });
    await load(page, fake);
    await showBook(page);
    const change = await openChange(page);
    const reset = change.locator('[data-test="book-preset-reset"]');
    await expect(reset).toHaveCount(0);

    await change.locator('[data-test="book-tick-in-gift"]').click();
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Work only (changed)');
    await expect(reset).toHaveText('Reset to Work only');
    await expect(reset).toHaveClass(/btn--link/);
    // The select's current entry is disabled; it lists what ze can switch to.
    await page.getByRole('combobox', { name: 'Preset' }).click();
    await expect(page.getByRole('option', { name: 'Work only (changed)' })).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('option')).toHaveText(['Work only (changed)', 'Seven']);
    await page.keyboard.press('Escape');

    await reset.click();
    await expect(page.locator('[data-test="book-preset"]')).not.toContainText('(changed)');
    await expect(reset).toHaveCount(0);
    expect(lastPut(fake)).toEqual({ preset: 'work_only', income: ['paid_work'], expense_all: true, expense: [] });
    await expect(countingLine(page)).toHaveText('Counting with Work only: payments marked Paid work, and every expense except Private.');
    await expect(bookRows(page)).toHaveCount(2);
  });

  test('with no box ticked, the empty state says where to tick', async ({ page }) => {
    const fake = newFake({ payments: [payment(1)], expenses: [expense(101)], selection: { preset: 'work_only', income: [], expense_all: false, expense: [] } });
    await load(page, fake);
    await showBook(page);
    const empty = page.locator('[data-test="book-empty"]');
    await expect(empty).toContainText('Nothing is counted');
    await expect(empty).toContainText('Select a category under Change what counts.');
    await expect(empty).not.toContainText('Nothing counted yet');
    await expect(page.locator('[data-test="book-period"]')).toHaveCount(0);
  });
});

// design_agent c67318 on #10635 (§3.17, §3.41): every fold's summary leads
// with one muted caret that turns down when open, and the native marker is
// hidden. Read from the computed style, so a lost class or a second marker
// fails here, not only in a screenshot.
async function foldMarker(summary: Locator) {
  return summary.evaluate((el) => {
    const before = getComputedStyle(el, '::before');
    return {
      content: before.content,
      transform: before.transform,
      listStyle: getComputedStyle(el).listStyleType,
      minHeight: el.getBoundingClientRect().height,
    };
  });
}

async function expectFoldMarker(summary: Locator, details: Locator) {
  const closed = await foldMarker(summary);
  expect(closed.content).toBe('"▸"');
  expect(closed.listStyle).toBe('none');
  expect(closed.transform).toBe('none');
  expect(closed.minHeight).toBeGreaterThanOrEqual(44);
  await summary.click();
  await expect(details).toHaveAttribute('open', '');
  // Rotated 90°: matrix(0, 1, -1, 0, 0, 0), allowing for float noise.
  await expect.poll(async () => {
    const t = (await foldMarker(summary)).transform;
    const m = t.match(/matrix\(([^)]+)\)/);
    if (!m) return t;
    const [a, b] = m[1].split(',').map(Number);
    return Math.abs(a) < 1e-6 && Math.abs(b - 1) < 1e-6 ? 'down' : t;
  }).toBe('down');
}

test.describe('#10635 every fold shows its marker (design_agent c67318)', () => {
  test('"Change what counts" leads with one caret that turns down when open', async ({ page }) => {
    const fake = newFake({ payments: [payment(1)] });
    await load(page, fake);
    await showBook(page);
    await expectFoldMarker(page.locator('[data-test="book-change-summary"]'), page.locator('[data-test="book-change"]'));
  });

  test("an edit dialog's History fold shows the same caret", async ({ page }) => {
    const fake = newFake({ payments: [payment(1)] });
    await load(page, fake);
    await showBook(page);
    const row = bookRows(page).first();
    const narrow = await page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);
    if (narrow) await row.locator('[data-test="book-card-who"]').click();
    else await row.locator('[data-test="book-row-edit"]').click();
    const dialog = page.getByRole('dialog', { name: 'Edit payment' });
    await expect(dialog).toBeVisible();
    await expectFoldMarker(dialog.locator('[data-test="edit-history-summary"]'), dialog.locator('[data-test="edit-history"]'));
  });
});

// system_3 #12304 ruling 2: the preset's "Name" takes no maxlength, so a
// paste stays whole; the server's refusal, printed at the field, is the limit.
test('#12304 a 75-character paste into the preset name stays whole, and Save prints the limit at the field', async ({ page }) => {
  const fake = newFake({
    payments: [payment(1), payment(2, { category: 'gift', note: 'Birthday', sender_name: 'Aunt Ada', gross_cents: 5000 })],
    expenses: [expense(101)],
  });
  await load(page, fake);
  await showBook(page);
  const change = await openChange(page);
  await change.locator('[data-test="book-tick-in-gift"]').click();
  await change.locator('[data-test="book-save-preset"]').click();
  const dialog = page.getByRole('dialog', { name: 'Save as preset' });
  const name = dialog.locator('[data-test="book-preset-name"]');
  await expect(name).not.toHaveAttribute('maxlength', /.*/);
  await name.focus();
  const long = 'Jobcenter Weiterbewilligungsantrag mit Anlage EKS für das Jahr 2026 komplet';
  expect(long.length).toBe(75);
  await page.keyboard.insertText(long);
  await expect(name).toHaveValue(long);

  await dialog.locator('[data-test="book-preset-confirm"]').click();
  const field = dialog.locator('.field').filter({ has: page.locator('[data-test="book-preset-name"]') });
  await expect(field).toContainText('Keep the name to one line of at most 60 characters.');
  await expect(name).toHaveValue(long);
  await expect(name).toBeFocused();
  await expect(dialog).toBeVisible();
});

// system_3 #12324: a change of what counts after a row's save opens no
// month and scrolls nothing, and "Save as preset" saves and selects as one
// outcome.
test.describe('#12324 the Book stays where ze is, and a half-saved preset is said', () => {
  // Eight months of counted work, newest open, and two Gift payments in
  // months far down the page (as the review's walk had October and August).
  const months = ['2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06', '2026-05', '2026-04'];
  const work = months.flatMap((m, i) => [0, 1, 2].map((j) => payment(100 + i * 3 + j, { paid_on: `${m}-1${j}T00:00:00Z`, note: `Work ${m}/${j}` })));
  const gifts = [
    payment(200, { paid_on: '2026-08-05T00:00:00Z', category: 'gift', note: 'Gift August', sender_name: 'Aunt Ada', gross_cents: 5000 }),
    payment(201, { paid_on: '2026-04-05T00:00:00Z', category: 'gift', note: 'Gift April', sender_name: 'Aunt Ada', gross_cents: 5000 }),
  ];
  const openMonths = (page: Page) =>
    page.locator('details[data-test="book-month"]').evaluateAll((ds) => ds.filter((d) => (d as HTMLDetailsElement).open).map((d) => d.getAttribute('data-group')));

  test('after a row is edited and saved, ticking Gift opens no month and leaves the page where it was', async ({ page }) => {
    const fake = newFake({ payments: [...work, ...gifts], expenses: [] });
    await load(page, fake);
    await showBook(page);
    await expect(openMonths(page)).resolves.toEqual(['2026-11']);

    // Edit a row of the open month and save it: the reload reveals it.
    const row = bookRows(page).first();
    const narrow = await page.evaluate(() => window.matchMedia('(max-width: 640px)').matches);
    if (narrow) await row.locator('[data-test="book-card-who"]').click();
    else await row.locator('[data-test="book-row-edit"]').click();
    const dialog = page.getByRole('dialog', { name: 'Edit payment' });
    await dialog.getByRole('textbox', { name: 'Amount (€)' }).fill('351,00');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-test="book-panel"]')).toContainText('€351.00');

    const change = await openChange(page);
    const gift = change.locator('[data-test="book-tick-in-gift"]');
    await gift.scrollIntoViewIfNeeded();
    const before = { y: await page.evaluate(() => window.scrollY), open: await openMonths(page) };
    const rowsBefore = await page.locator('[data-test="book-row"]').count();
    await gift.click();

    // The two Gift rows are counted now, in their closed months.
    await expect(page.locator('[data-test="book-row"]')).toHaveCount(rowsBefore + 2);
    expect(lastPut(fake).income).toEqual(['paid_work', 'gift']);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before.y);
    expect(await openMonths(page)).toEqual(before.open);
    await expect(gift).toBeInViewport();
  });

  async function savePresetNamed(page: Page, name: string): Promise<Locator> {
    const change = await openChange(page);
    await change.locator('[data-test="book-tick-in-gift"]').click();
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Work only (changed)');
    await change.locator('[data-test="book-save-preset"]').click();
    const dialog = page.getByRole('dialog', { name: 'Save as preset' });
    await dialog.locator('[data-test="book-preset-name"]').fill(name);
    await dialog.locator('[data-test="book-preset-confirm"]').click();
    return dialog;
  }

  const halfSaved = (page: Page) => page.locator('[data-test="book-preset-half-saved"]');
  const HALF = 'The preset “Jobcenter” was saved, but the Book is not counting by it yet. Choose it in the Preset list.';

  test('the preset is made but selecting it fails: it is in the list, the dialog closes, and the line says so', async ({ page }) => {
    const fake = newFake({ payments: [payment(1), gifts[0]], expenses: [] });
    await load(page, fake);
    let failOnce = true;
    await page.route(/\/api\/invoicing\/book\/selection$/, (route) => {
      const body = route.request().postData() || '';
      if (route.request().method() === 'PUT' && failOnce && JSON.parse(body).preset === '7') {
        failOnce = false;
        return json(route, 500, { error: { code: 'internal', message: "Error saving the Book's selection" } });
      }
      return route.fallback();
    });
    await showBook(page);
    const dialog = await savePresetNamed(page, 'Jobcenter');

    await expect(dialog).toBeHidden();
    await expect(halfSaved(page)).toHaveText(HALF);
    await expect(halfSaved(page)).toHaveAttribute('role', 'status');
    // In the list, and the Book still counts the ticks, not the preset.
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Work only (changed)');
    await page.locator('[data-test="book-preset"]').click();
    await expect(page.getByRole('option', { name: 'Jobcenter' })).toBeVisible();
    await page.getByRole('option', { name: 'Jobcenter' }).click();

    // Choosing it counts by it, and the line goes.
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Jobcenter');
    expect(lastPut(fake).preset).toBe('7');
    await expect(halfSaved(page)).toHaveCount(0);
  });

  test('the create is stored but answers 500: the Book is re-read and the preset is taken as saved', async ({ page }) => {
    const fake = newFake({ payments: [payment(1), gifts[0]], expenses: [] });
    await load(page, fake);
    await page.route(/\/api\/invoicing\/book\/presets$/, (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const b = JSON.parse(route.request().postData() || '{}');
      fake.presets.push({ id: String(fake.nextPresetId), name: b.name, builtin: false, income: b.income, expense_all: false, expense: b.expense });
      fake.nextPresetId += 1;
      return json(route, 500, { error: { code: 'internal', message: "Error reading the Book's selection" } });
    });
    await showBook(page);
    const dialog = await savePresetNamed(page, 'Jobcenter');

    await expect(dialog).toBeHidden();
    await expect(halfSaved(page)).toHaveText(HALF);
    expect(fake.requests.some((r) => r.method === 'GET' && r.path === '/invoicing/book/selection')).toBe(true);
    await page.locator('[data-test="book-preset"]').click();
    await expect(page.getByRole('option', { name: 'Jobcenter' })).toBeVisible();
  });

  test('a name already in the list is still refused at the name, never taken as this save', async ({ page }) => {
    const jobcenter: Preset = { id: '7', name: 'Jobcenter', builtin: false, income: ['paid_work'], expense_all: false, expense: COUNTABLE };
    const fake = newFake({ payments: [payment(1), gifts[0]], expenses: [], presets: [jobcenter], nextPresetId: 8 });
    await load(page, fake);
    await showBook(page);
    const dialog = await savePresetNamed(page, 'Jobcenter');

    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('A preset named “Jobcenter” already exists. Choose another name.');
    await expect(halfSaved(page)).toHaveCount(0);
    expect(fake.presets).toHaveLength(1);
  });
});

// system_3 #12305 ruling 1: "Save as preset" uses the shared footer, so on a
// phone its buttons stack full width, Save first (§3.114).
test('#12305 at 390: the preset dialog stacks Save above Cancel, both full width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fake = newFake({
    payments: [payment(1), payment(2, { category: 'gift', note: 'Birthday', sender_name: 'Aunt Ada', gross_cents: 5000 })],
    expenses: [expense(101)],
  });
  await load(page, fake);
  await showBook(page);
  const change = await openChange(page);
  await change.locator('[data-test="book-tick-in-gift"]').click();
  await change.locator('[data-test="book-save-preset"]').click();
  const dialog = page.getByRole('dialog', { name: 'Save as preset' });
  await dialog.locator('[data-test="book-preset-name"]').fill('Jobcenter');
  const save = await dialog.locator('[data-test="book-preset-confirm"]').boundingBox();
  const cancel = await dialog.locator('[data-test="book-preset-cancel"]').boundingBox();
  const name = await dialog.locator('[data-test="book-preset-name"]').boundingBox();
  if (!save || !cancel || !name) throw new Error('no box');
  expect(save.y + save.height).toBeLessThanOrEqual(cancel.y);
  expect(Math.abs(save.width - cancel.width)).toBeLessThan(1);
  // Full width: as wide as the Name field above them.
  expect(save.width).toBeGreaterThanOrEqual(name.width - 1);
});

// system_3 #12313 (§3.173 Decisions 6 and 7): a double tap, two real presses
// at one point 120 ms apart, does no more than its first press would.
for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`#12313 at ${size.width}: a double tap on "Delete preset" arms it and deletes nothing`, async ({ page }) => {
    await page.setViewportSize(size);
    const jobcenter: Preset = { id: '7', name: 'Jobcenter', builtin: false, income: ['paid_work', 'gift'], expense_all: false, expense: COUNTABLE };
    const fake = newFake({
      payments: [payment(1)],
      presets: [jobcenter],
      selection: { preset: '7', income: ['paid_work', 'gift'], expense_all: false, expense: COUNTABLE },
      nextPresetId: 8,
    });
    await load(page, fake);
    await showBook(page);
    const change = await openChange(page);
    const del = change.locator('[data-test="book-delete-preset"]');
    expect(await pressTwice(page, del)).toBeLessThan(600);
    await page.waitForTimeout(300);
    expect(fake.requests.some((r) => r.method === 'DELETE')).toBe(false);
    await expect(del).toHaveText('Delete “Jobcenter”');
    await pastDeaf(page);
    await del.click();
    await expect(page.locator('[data-test="book-preset"]')).toContainText('Custom');
    expect(fake.presets).toHaveLength(0);
  });
}
