import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { pastDeaf, pressTwice } from './helpers/armedPress';
import { openWaysIn } from './helpers/waysIn';

/** Invoices app, Transactions (system_3 #10627, design §3.143 Decisions 1
 *  and 2): four tabs, each with one job; Transactions takes Payments' place
 *  and its component; the page lead names both directions; and the head row
 *  holds the four ways in, in order, "Enter expense by hand" moved here from
 *  the Book. Every call is answered by an in-memory fake; a catch-all
 *  /api/ → 404 is registered FIRST so nothing reaches the live server. */

type Json = Record<string, any>;

const CATEGORIES = ['materials and supplies', 'travel', 'other'];

interface Fake {
  payments: Json[];
  expenses: Json[];
  categories: Json[];
  requests: Array<{ method: string; path: string; body: string }>;
  // A table whose bulk remove the server refuses, with the error it sends.
  refuseRemove?: Record<string, Json>;
}

const newFake = (over: Partial<Fake> = {}): Fake => ({
  payments: [],
  expenses: [],
  categories: CATEGORIES.map((name, i) => ({ id: i + 1, name, counts_as: name, builtin: true, created_at: '2026-01-01T00:00:00Z' })),
  requests: [],
  ...over,
});

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path, body: req.postData() || '' });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2' }] });
    // The lists leave removed rows out, as the server does (#10555-A2).
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments.filter((p) => !p.removed_at) });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses.filter((e) => !e.removed_at) });
    // What the Book counts (system_3 #10635): the starting selection, Work only.
    if (path === '/invoicing/book/selection' && method === 'GET') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    // Bulk remove, all or nothing per table (aspirant-server invoicing_remove.go).
    const remove = path.match(/^\/invoicing\/(payments|expenses)\/remove$/);
    if (remove && method === 'POST') {
      const table = remove[1];
      const refusal = fake.refuseRemove && fake.refuseRemove[table];
      if (refusal) return json(route, 409, { error: refusal });
      const { ids } = JSON.parse(req.postData() || '{}');
      for (const r of table === 'payments' ? fake.payments : fake.expenses) if (ids.includes(r.id)) r.removed_at = '2026-11-12T22:00:00Z';
      return json(route, 200, { action: 'remove', ids });
    }
    const patch = path.match(/^\/invoicing\/(payments|expenses)\/(\d+)$/);
    if (patch && method === 'PATCH') {
      const list = patch[1] === 'payments' ? fake.payments : fake.expenses;
      const record = list.find((r) => r.id === Number(patch[2]));
      if (!record) return json(route, 404, { error: { code: 'not_found', message: 'not found' } });
      Object.assign(record, JSON.parse(req.postData() || '{}'));
      return json(route, 200, patch[1] === 'payments' ? { payment: record } : { expense: record });
    }
    if (path === '/invoicing/expense-categories' && method === 'GET') return json(route, 200, { categories: fake.categories });
    if (path === '/invoicing/expenses/manual' && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      const expense = {
        id: 100 + fake.expenses.length, source: 'manual', entry: 'manual', transaction_id: `M-e${fake.expenses.length}`,
        currency: 'EUR', client_id: null, ...body, paid_on: `${body.paid_on}T00:00:00Z`,
      };
      fake.expenses.push(expense);
      return json(route, 201, { expense });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, fake: Fake): Promise<void> {
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

const WAYS_IN = [
  ['manual-new', 'Enter payment by hand'],
  ['expense-new', 'Enter expense by hand'],
  ['payments-import', 'Import PayPal file'],
  ['n26-import', 'Import N26 files'],
] as const;

test.describe('#10627 Invoices app: Transactions, its lead and four ways in', () => {
  test('the tabs are Transactions, Invoices, Book, Clients, and Transactions opens first', async ({ page }) => {
    await open(page, newFake());
    await expect(page.getByRole('tab')).toHaveText(['Transactions', 'Invoices', 'Book', 'Clients']);
    await expect(page.getByRole('tab', { name: 'Transactions' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Transactions', level: 2 })).toBeAttached();
  });

  // The lead shows only before first use since system_3 #11019-A1 (Design
  // ack c69874 item 4). This fixture always has a client, so the book is in
  // use and the lead is gone; its words are pinned on the first-use page in
  // invoicing.spec.ts ('the intro shows only before first use').
  test('a book in use shows no page lead', async ({ page }) => {
    await open(page, newFake());
    // The page has loaded: the complete profile's Issuer line (system_3 #12276).
    await expect(page.locator('[data-test="profile-line"]')).toBeVisible();
    await expect(page.locator('.page-subtitle')).toHaveCount(0);
  });

  test('the head row holds the four ways in, in order, all secondary', async ({ page }) => {
    await open(page, newFake());
    const buttons = page.locator('.ways-in button');
    await expect(buttons).toHaveText(WAYS_IN.map(([, label]) => label));
    const ids = await buttons.evaluateAll((els) => els.map((el) => el.getAttribute('data-test')));
    expect(ids).toEqual(WAYS_IN.map(([id]) => id));
    for (const [id] of WAYS_IN) await expect(page.locator(`[data-test="${id}"]`)).toHaveClass(/btn--secondary/);
    // Reading order matches DOM order: left to right on one row, top to
    // bottom when stacked.
    const boxes = await Promise.all(WAYS_IN.map(([id]) => page.locator(`[data-test="${id}"]`).boundingBox()));
    for (let i = 1; i < boxes.length; i++) {
      const [a, b] = [boxes[i - 1]!, boxes[i]!];
      const sameRow = Math.round(a.y) === Math.round(b.y);
      if (sameRow) expect(a.x, `${WAYS_IN[i - 1][1]} left of ${WAYS_IN[i][1]}`).toBeLessThan(b.x);
      else expect(a.y, `${WAYS_IN[i - 1][1]} above ${WAYS_IN[i][1]}`).toBeLessThan(b.y);
    }
  });

  test('each way in opens its dialog', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);

    await openWaysIn(page);
    await page.locator('[data-test="manual-new"]').click();
    const payment = page.getByRole('dialog', { name: 'Enter payment by hand' });
    await expect(payment).toBeVisible();
    await payment.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(payment).toBeHidden();

    // Categories load when the expense dialog opens, not with the panel.
    expect(fake.requests.some((r) => r.path === '/invoicing/expense-categories')).toBe(false);
    await openWaysIn(page);
    await page.locator('[data-test="expense-new"]').click();
    const expense = page.getByRole('dialog', { name: 'Enter expense by hand' });
    await expect(expense).toBeVisible();
    await expense.getByRole('combobox', { name: 'Category' }).click();
    // Starters with their capital, in the one order (#12288).
    await expect(page.getByRole('option')).toHaveText(['Materials and supplies', 'Other', 'Travel']);
    await page.getByRole('option', { name: 'Travel' }).click();
    // A category was chosen, so Cancel asks before it is thrown away
    // (system_3 #11668); "Discard changes" closes.
    await expense.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(expense.locator('[data-test="unsent-ask-line"]')).toBeVisible();
    await page.waitForTimeout(700); // "Discard changes" waits 600 ms from when it shows (system_3 #12313).
    await expense.locator('[data-test="unsent-discard"]').click();
    await expect(expense).toBeHidden();

    // The imports open the system file dialog, on their own inputs: PayPal
    // takes one CSV or Excel file, N26 several CSVs or PDFs.
    await openWaysIn(page);
    const [paypal] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-test="payments-import"]').click()]);
    expect(await paypal.element().getAttribute('data-test')).toBe('payments-file');
    expect(paypal.isMultiple()).toBe(false);
    await openWaysIn(page);
    const [n26] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-test="n26-import"]').click()]);
    expect(await n26.element().getAttribute('data-test')).toBe('n26-file-input');
    expect(n26.isMultiple()).toBe(true);
  });

  test('an expense entered on Transactions is confirmed there and lands in the Book', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openWaysIn(page);
    await page.locator('[data-test="expense-new"]').click();
    await page.locator('[data-test="expense-date"]').fill('2026-07-20');
    await page.locator('[data-test="expense-amount"]').fill('45,99');
    await page.getByRole('combobox', { name: 'Category' }).click();
    await page.getByRole('option', { name: 'materials and supplies' }).click();
    await page.locator('[data-test="expense-note"]').fill('Guitar strings');
    await page.locator('[data-test="expense-save"]').click();

    await expect(page.getByRole('dialog', { name: 'Enter expense by hand' })).toBeHidden();
    await expect(page.locator('[data-test="manual-summary-expense"]')).toHaveText('By hand: 1 expense added to your book.');
    await page.getByRole('tab', { name: 'Book' }).click();
    await expect(page.locator('[data-test="book-row"]')).toContainText('Guitar strings');
  });

  test('the Book no longer offers "Enter expense by hand"', async ({ page }) => {
    await open(page, newFake());
    await page.getByRole('tab', { name: 'Book' }).click();
    await expect(page.locator('[data-test="book-panel"]')).toBeVisible();
    await expect(page.locator('[data-test="book-panel"] [data-test="expense-new"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enter expense by hand' })).toHaveCount(0);
  });

  // design_agent c66159 (refining c61923 for four, §3.135 Decisions 1-2):
  // the ways in are one row of four, a 2×2 of equal columns (by hand, then
  // from a file), or four stacked full width; never 3+1 or 2+1+1. Keyed on
  // the row's width, so it is swept. Resizing leaves the sidebar in whatever
  // state the last width put it, so 641 and 768 in their default sidebar
  // state are pinned to the 2×2 on a fresh load in invoicing-n26.spec.ts.
  test('the head row is one row, a 2×2 or four stacked, never a partial row', async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1100, height: 900 });
    await open(page, newFake());
    const sweep = [641];
    for (let w = 360; w <= 1100; w += 4) sweep.push(w);
    const seen = new Set<string>();
    for (const w of sweep) {
      await page.setViewportSize({ width: w, height: 900 });
      // Measure only once layout has settled (system_3 #10670). WebKit can
      // report a button still laid out for the previous container-query
      // state on the first frame after a large jump, e.g. 641 -> 360, which
      // read as a 74px-narrow stacked button. Each read waits two frames
      // inside the same evaluate (one round-trip per width keeps the sweep
      // inside its timeout on mobile-safari), and a read that breaks a rule
      // is taken once more before it is asserted.
      const measure = () => page.evaluate(async (ids) => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
        const row = document.querySelector('.ways-in') as HTMLElement;
        const bs = ids.map((id) => document.querySelector(`[data-test="${id}"]`) as HTMLElement);
        const rects = bs.map((b) => b.getBoundingClientRect());
        const tops = [...new Set(rects.map((r) => Math.round(r.top)))];
        const lineHeight = (b: HTMLElement) => parseFloat(getComputedStyle(b).lineHeight) || 0;
        return {
          perRow: tops.map((t) => rects.filter((r) => Math.round(r.top) === t).length),
          rowWidth: Math.round(row.getBoundingClientRect().width),
          widths: rects.map((r) => Math.round(r.width)),
          lefts: rects.map((r) => Math.round(r.left)),
          overflow: bs.map((b) => b.scrollWidth - b.clientWidth),
          rowGap: getComputedStyle(row).rowGap,
          columnGap: getComputedStyle(row).columnGap,
          oneLine: bs.every((b) => { const span = b.querySelector('span') || b; return span.getBoundingClientRect().height < 2 * lineHeight(b); }),
        };
      }, WAYS_IN.map(([id]) => id));
      const valid = (r: Awaited<ReturnType<typeof measure>>) => {
        const sh = r.perRow.join('+');
        if (!['4', '2+2', '1+1+1+1'].includes(sh) || !r.oneLine || r.overflow.some((o) => o > 0)) return false;
        if (sh === '2+2' && (Math.abs(r.widths[0] - r.widths[1]) > 1 || r.lefts[0] !== r.lefts[2] || r.lefts[1] !== r.lefts[3])) return false;
        if (sh === '1+1+1+1' && r.widths.some((bw) => Math.abs(bw - r.rowWidth) > 1)) return false;
        return true;
      };
      let m = await measure();
      if (!valid(m)) m = await measure();
      const shape = m.perRow.join('+');
      seen.add(shape);
      if (w === 641 || w === 768) console.log(`ways-in @${w}: ${JSON.stringify(m)}`);
      expect(['4', '2+2', '1+1+1+1'], `layout at ${w}px`).toContain(shape);
      expect(m.oneLine, `a label wraps at ${w}px`).toBe(true);
      for (const o of m.overflow) expect(o, `a label is clipped at ${w}px`).toBeLessThanOrEqual(0);
      if (shape === '2+2') {
        expect(Math.abs(m.widths[0] - m.widths[1]), `equal columns at ${w}px`).toBeLessThanOrEqual(1);
        expect(m.lefts[0], `columns align at ${w}px`).toBe(m.lefts[2]);
        expect(m.lefts[1], `columns align at ${w}px`).toBe(m.lefts[3]);
      }
      // c66182: the stack takes an 8px gap; one row and the 2×2 keep 12px.
      if (shape === '1+1+1+1') expect(m.rowGap, `stacked gap at ${w}px`).toBe('8px');
      else expect([m.rowGap, m.columnGap], `gap at ${w}px`).toEqual(['12px', '12px']);
      if (shape === '1+1+1+1') for (const bw of m.widths) expect(Math.abs(bw - m.rowWidth), `stacked full width at ${w}px`).toBeLessThanOrEqual(1);
    }
    // The sweep reached all three states, so none of the asserts above is vacuous.
    expect([...seen].sort()).toEqual(['1+1+1+1', '2+2', '4']);
  });
});

/** #10630 (design §3.143 Decision 3): one list of money in and out, newest
 *  first, in one row format, with the source on the date line, a §3.114
 *  phone card, and a direction filter whose category options follow it.
 *  Invented records only. */

const pay = (over: Json): Json => ({
  kind: 'incoming', currency: 'EUR', fee_cents: 0, net_cents: 0, sender_email: '', reference: '', method: '',
  client_id: null, on_invoice: false, on_issued_invoice: false, invoice: null, removed_at: null, ...over,
});

const spend = (over: Json): Json => ({ currency: 'EUR', client_id: null, reference: '', payee: '', removed_at: null, ...over });

const mixedFake = () =>
  newFake({
    payments: [
      // Out of order on purpose: the list sorts, not the server.
      pay({
        id: 3, transaction_id: 'M-p3', source: 'manual', entry: 'manual', method: 'cash', paid_on: '2026-09-20T00:00:00Z',
        created_at: '2026-09-20T10:00:00Z', sender_name: 'Oma Esempio', note: 'Birthday', category: 'gift', gross_cents: 5000,
        // Only a cancelled invoice lists it: the server names none.
        on_invoice: true,
      }),
      pay({
        id: 1, transaction_id: 'N26-P1', source: 'n26', entry: 'import', paid_on: '2026-10-14T00:00:00Z',
        created_at: '2026-10-15T09:00:00Z', sender_name: 'Galerie Nord', note: 'Mural, October', category: 'paid_work', client_id: 1,
        gross_cents: 120000, on_invoice: true, on_issued_invoice: true, invoice: { id: 7, status: 'issued', invoice_number: '2026-014' },
      }),
      pay({
        id: 2, transaction_id: 'PP-P2', source: 'paypal', entry: 'import', paid_on: '2026-10-03T00:00:00Z',
        created_at: '2026-10-04T09:00:00Z', sender_name: 'Mara Esempio', sender_email: 'mara@example.test', note: 'Portrait',
        category: 'paid_work', client_id: 1, gross_cents: 45000, on_invoice: true, invoice: { id: 12, status: 'draft', invoice_number: null },
      }),
      // "Other" is an income category and an expense category: the filter
      // must keep them apart (design_agent c66290).
      pay({
        id: 4, transaction_id: 'PP-P4', source: 'paypal', entry: 'import', paid_on: '2026-08-10T00:00:00Z',
        created_at: '2026-08-11T09:00:00Z', sender_name: 'Kiosk Esempio', note: 'Refund of a deposit', category: 'other', gross_cents: 2000,
      }),
    ],
    expenses: [
      spend({
        id: 102, transaction_id: 'M-e2', source: 'manual', entry: 'manual', paid_on: '2026-09-28T00:00:00Z',
        created_at: '2026-09-28T18:00:00Z', payee: 'Deutsche Bahn', note: 'Train to Leipzig', category: 'travel', amount_cents: 8900,
      }),
      // Same day as N26-P1, entered later, so it comes first.
      spend({
        id: 101, transaction_id: 'N26-E1', source: 'n26', entry: 'import', paid_on: '2026-10-14T00:00:00Z',
        created_at: '2026-10-16T08:00:00Z', reference: 'Colorificio Esempio', note: 'Pagamento con carta',
        category: 'materials and supplies', amount_cents: 3499,
      }),
      spend({
        id: 103, transaction_id: 'N26-E3', source: 'n26', entry: 'import', paid_on: '2026-08-05T00:00:00Z',
        created_at: '2026-08-06T08:00:00Z', reference: 'Copyshop Esempio', note: 'Prints', category: 'other', amount_cents: 1250,
      }),
    ],
  });

const ROWS = '[data-test="payment-row"], [data-test="expense-row"]';
const NEWEST_FIRST = ['N26-E1', 'N26-P1', 'PP-P2', 'M-e2', 'M-p3', 'PP-P4', 'N26-E3'];

const txns = (page: Page) => page.locator(ROWS).evaluateAll((els) => els.map((el) => el.getAttribute('data-txn')));
const row = (page: Page, txn: string) => page.locator(`${ROWS}`).and(page.locator(`[data-txn="${txn}"]`));

async function categoryOptions(page: Page): Promise<string[]> {
  await page.locator('[data-test="category-filter"]').click();
  const labels = await page.getByRole('option').allTextContents();
  await page.keyboard.press('Escape');
  return labels.map((l) => l.trim());
}

async function pickCategory(page: Page, name: string, group?: string): Promise<void> {
  await page.locator('[data-test="category-filter"]').click();
  const scope = group ? page.getByRole('group', { name: group, exact: true }) : page;
  await scope.getByRole('option', { name, exact: true }).click();
}

// Under All the open filter is "All categories" on its own, then a group per
// direction: [plain options, [group label, its options]...].
async function categoryGroups(page: Page): Promise<{ plain: string[]; groups: [string, string[]][] }> {
  await page.locator('[data-test="category-filter"]').click();
  const listbox = page.getByRole('listbox');
  const plain = await listbox.evaluate((lb) =>
    [...lb.querySelectorAll('[role="option"]')]
      .filter((o) => !o.closest('[role="group"]'))
      .map((o) => (o.textContent || '').trim()),
  );
  const groups: [string, string[]][] = [];
  for (const g of await listbox.getByRole('group').all()) {
    const name = await g.evaluate((el) => {
      const id = el.getAttribute('aria-labelledby');
      return ((id && document.getElementById(id)?.textContent) || '').trim();
    });
    groups.push([name, (await g.getByRole('option').allTextContents()).map((l) => l.trim())]);
  }
  await page.keyboard.press('Escape');
  return { plain, groups };
}

test.describe('#10630 Transactions: one list of money in and out', () => {
  test('both directions in one list, newest first, the same day ordered by entry', async ({ page }) => {
    await open(page, mixedFake());
    await expect.poll(() => txns(page)).toEqual(NEWEST_FIRST);
    const directions = await page.locator(ROWS).evaluateAll((els) => els.map((el) => el.getAttribute('data-direction')));
    expect(directions).toEqual(['out', 'in', 'in', 'out', 'in', 'in', 'out']);
  });

  test('each row reads who, what it was for, category, client and invoice, and the signed amount', async ({ page }) => {
    await open(page, mixedFake());
    const expect1 = async (txn: string, who: string, what: string | null, amount: string) => {
      const r = row(page, txn);
      await expect(r.locator('[data-test="row-who"]')).toHaveText(who);
      if (what === null) await expect(r.locator('[data-test="row-what"]')).toHaveCount(0);
      else await expect(r.locator('[data-test="row-what"]')).toHaveText(what);
      await expect(r.locator('[data-test="row-amount"]')).toHaveText(amount);
    };
    await expect1('N26-P1', 'Galerie Nord', 'Mural, October', '€1,200.00');
    await expect1('PP-P2', 'Mara Esempio', 'Portrait', '€450.00');
    await expect1('M-p3', 'Oma Esempio', 'Birthday', '€50.00');
    // §3.140 Decision 3: an import's payee is its reference; a hand entry's
    // is "Paid to" (the payee field), never its free-text reference.
    await expect1('N26-E1', 'Colorificio Esempio', 'Pagamento con carta', '-€34.99');
    await expect1('M-e2', 'Deutsche Bahn', 'Train to Leipzig', '-€89.00');

    // Money in names its invoice: issued by number, a draft as Draft, and
    // nothing when only a cancelled invoice lists it.
    await expect(row(page, 'N26-P1').locator('[data-test="row-invoice"]')).toHaveText('Invoice 2026-014');
    await expect(row(page, 'PP-P2').locator('[data-test="row-invoice"]')).toHaveText('Draft');
    await expect(row(page, 'M-p3').locator('[data-test="row-invoice"]')).toHaveCount(0);
    // The client shows where it is not the payer (system_3 #12275 ruling 2).
    await expect(row(page, 'PP-P2').locator('[data-test="row-client"]')).toContainText('Galerie Nord');
    await expect(row(page, 'N26-P1').locator('[data-test="payment-category"], [data-test="row-category"]')).toContainText('Paid work');
    // Money out has its category, and no client or invoice.
    // An expense's category is a select on a wide screen (system_3 #11567)
    // and text on a phone card, as a payment's.
    await expect(row(page, 'N26-E1').locator('[data-test="table-expense-category"], [data-test="row-category"]')).toContainText('Materials and supplies');
    await expect(row(page, 'N26-E1').locator('[data-test="row-client"], [data-test="row-invoice"]')).toHaveCount(0);

    // §3.140 Decision 2: in in body ink, out in the error text red.
    const ink = (sel: string, token: string) =>
      page.locator(sel).first().evaluate((el, t) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${t})`;
        el.parentElement!.appendChild(probe);
        const want = getComputedStyle(probe).color;
        probe.remove();
        return { got: getComputedStyle(el).color, want };
      }, token);
    const inInk = await ink('[data-txn="N26-P1"] [data-test="row-amount"]', '--text-body');
    expect(inInk.got).toBe(inInk.want);
    const outInk = await ink('[data-txn="N26-E1"] [data-test="row-amount"]', '--feedback-error-text');
    expect(outInk.got).toBe(outInk.want);
    expect(outInk.got).not.toBe(inInk.got);
  });

  test('the source sits on the muted date line', async ({ page }) => {
    await open(page, mixedFake());
    const sources = await page.locator(ROWS).locator('[data-test="row-source"]').allTextContents();
    expect(sources.map((s) => s.trim())).toEqual(['N26', 'N26', 'PayPal', 'By hand', 'By hand', 'PayPal', 'N26']);
    const muted = await page.locator('[data-txn="N26-E1"] [data-test="row-source"]').evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--text-muted)';
      document.body.appendChild(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(el).color === want;
    });
    expect(muted, 'the source is in muted ink').toBe(true);
  });

  test('the filter is All · In · Out, and the category options follow the direction', async ({ page }) => {
    await open(page, mixedFake());
    const direction = page.locator('[data-test="direction-filter"]');
    await expect(direction.getByRole('radio')).toHaveText(['All', 'In', 'Out']);
    await expect(direction.getByRole('radio', { name: 'All' })).toBeChecked();

    // Both directions (design_agent c66290, c66693 on system_3 #10702): "All
    // categories" on its own, then two groups, In and Out, income first. The
    // group names the direction, so no label carries an "In · " or "Out · "
    // prefix, and no group repeats a label, though "Other" is a category on
    // both sides.
    const both = await categoryGroups(page);
    expect(both.plain, '"All categories" sits in no group').toEqual(['All categories']);
    expect(both.groups).toEqual([
      ['In', ['Uncategorised', 'Paid work', 'Gift', 'Loan', 'Refund', 'Other']],
      ['Out', ['Materials and supplies', 'Other', 'Travel']],
    ]);
    const labels = both.groups.flatMap(([, options]) => options);
    expect(labels.filter((l) => /^(In|Out) · /.test(l)), 'no prefixed labels').toEqual([]);
    for (const [name, options] of both.groups) {
      expect(new Set(options).size, `no duplicate labels in ${name}`).toBe(options.length);
    }
    await pickCategory(page, 'Other', 'Out');
    await expect.poll(() => txns(page)).toEqual(['N26-E3']);
    expect(await page.locator(ROWS).evaluateAll((els) => els.map((el) => el.getAttribute('data-direction'))), 'Out\'s other is expenses only').toEqual(['out']);
    await expect(page.locator('[data-test="category-filter"]')).toContainText('Out · Other');
    await pickCategory(page, 'Other', 'In');
    await expect.poll(() => txns(page)).toEqual(['PP-P4']);
    await pickCategory(page, 'All categories');
    await expect.poll(() => txns(page), 'All categories brings back every row').toEqual(NEWEST_FIRST);
    await expect(page.locator('[data-test="category-filter"]')).toHaveText(/^\s*All categories/);

    // Under In or Out the labels are bare: the direction is already chosen.
    await direction.getByRole('radio', { name: 'Out' }).click();
    await expect.poll(() => txns(page)).toEqual(['N26-E1', 'M-e2', 'N26-E3']);
    expect(await categoryOptions(page)).toEqual(['All categories', 'Materials and supplies', 'Other', 'Travel']);
    await pickCategory(page, 'Travel');
    await expect.poll(() => txns(page)).toEqual(['M-e2']);

    // In does not offer travel, so the category falls back to all.
    await direction.getByRole('radio', { name: 'In' }).click();
    await expect.poll(() => txns(page)).toEqual(['N26-P1', 'PP-P2', 'M-p3', 'PP-P4']);
    await expect(page.locator('[data-test="category-filter"]')).toContainText('All categories');
    expect(await categoryOptions(page)).toEqual(['All categories', 'Uncategorised', 'Paid work', 'Gift', 'Loan', 'Refund', 'Other']);
    await pickCategory(page, 'Gift');
    await expect.poll(() => txns(page)).toEqual(['M-p3']);

    // All keeps a category it offers; the trigger names its group.
    await direction.getByRole('radio', { name: 'All' }).click();
    await expect.poll(() => txns(page)).toEqual(['M-p3']);
    await expect(page.locator('[data-test="category-filter"]')).toContainText('In · Gift');
    await pickCategory(page, 'All categories');
    await expect.poll(() => txns(page)).toEqual(NEWEST_FIRST);
  });

  // §3.149 Decision 2 (design_agent c67094 on system_3 #10750): the filter is
  // searchable while it lists zir own expense categories, and plain under In,
  // where it holds only the six fixed income labels.
  test('the category filter is searchable unless the direction is In', async ({ page }) => {
    await open(page, mixedFake());
    const direction = page.locator('[data-test="direction-filter"]');
    const filter = page.locator('[data-test="category-filter"]');
    await filter.click();
    await expect(page.locator('.select__search-input:visible')).toHaveCount(1);
    await page.locator('.select__search-input:visible').fill('trav');
    await expect(page.getByRole('option')).toHaveText(['Travel']);
    await page.keyboard.press('Escape');
    await direction.getByRole('radio', { name: 'In' }).click();
    await filter.click();
    await expect(page.getByRole('option').first()).toBeVisible();
    await expect(page.locator('.select__search-input:visible')).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  test('an expense has a checkbox; Select all counts every row but the issued invoice\'s payment', async ({ page }) => {
    await open(page, mixedFake());
    await openAllMonths(page);
    await expect(row(page, 'N26-E1').locator('[data-test="payment-select"]')).toHaveCount(1);
    await expect(row(page, 'N26-E1').locator('[data-test="payment-select-gutter"]')).toHaveCount(0);
    // Six rows: N26-P1 is on an issued invoice. Since system_3 #11020
    // (design ack c73490) the label names what it leaves out.
    const viewport = page.viewportSize();
    if (viewport && viewport.width < 640) await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 6 of 7 shown · 1 invoiced');
    await page.locator('[data-test="select-all-shown"]').getByRole('checkbox').check();
    await expect(page.locator('[data-test="bulk-category"]')).toContainText(setCategoryText(6));
  });

  // §3.114 card, in §3.143 Decision 3's order: the checkbox first, who
  // top-left, the amount top-right, then the date and source muted, then
  // what it was for, then the controls.
  test('on a phone each row is a card: checkbox, who and amount, date and source, what, controls', async ({ page }) => {
    const viewport = page.viewportSize();
    test.skip(!viewport || viewport.width >= 640, 'phone layout only');
    await open(page, mixedFake());
    await expect(page.locator('.payment-card')).toHaveCount(7);
    for (const txn of ['PP-P2', 'N26-E1']) {
      const card = page.locator(`.payment-card[data-txn="${txn}"]`);
      const box = async (sel: string) => (await card.locator(sel).first().boundingBox())!;
      const cardBox = (await card.boundingBox())!;
      const check = await box('[data-test="payment-select"]');
      const who = await box('[data-test="row-who"]');
      const amount = await box('[data-test="row-amount"]');
      const dateLine = await box('[data-test="row-date-line"]');
      const what = await box('[data-test="row-what"]');
      // Both directions read their category as text on a phone since
      // system_3 #11019-A4 (Design ack c69874 item 5); payments add the client.
      const control = await box('[data-test="row-category"]');
      expect(check.x, `${txn}: checkbox first`).toBeLessThan(who.x);
      expect(Math.abs(check.y + check.height / 2 - (who.y + who.height / 2)), `${txn}: checkbox beside who`).toBeLessThan(8);
      expect(amount.x + amount.width, `${txn}: amount at the right edge`).toBeGreaterThan(cardBox.x + cardBox.width - 40);
      expect(Math.abs(amount.y + amount.height / 2 - (who.y + who.height / 2)), `${txn}: amount on who's line`).toBeLessThan(8);
      expect(dateLine.y, `${txn}: date line under who`).toBeGreaterThanOrEqual(who.y + who.height - 1);
      expect(what.y, `${txn}: what under the date line`).toBeGreaterThanOrEqual(dateLine.y + dateLine.height - 1);
      expect(control.y, `${txn}: controls under what`).toBeGreaterThanOrEqual(what.y + what.height - 1);
    }
    // #11019-A4: a phone payment card carries no select; it reads
    // "{category} · {client}", and Edit payment is where they change. The
    // facts are .dot-join units, so no line starts or ends with the dot
    // (system_3 #12287; its own spec measures that).
    const payment = page.locator('.payment-card[data-txn="PP-P2"]');
    await expect(payment.locator('[data-test="payment-category"]')).toHaveCount(0);
    await expect(payment.locator('[data-test="row-category-client"]')).toHaveText(/^\S.* · .+$/);
    await expect(page.locator('.payment-card[data-txn="N26-E1"] [data-test="row-date-line"]')).toHaveText('14 Oct 2026 · N26');
    await expect(page.locator('.payment-card[data-txn="M-e2"] [data-test="row-date-line"]')).toHaveText('28 Sep 2026 · By hand');
    // No sideways scroll at 390.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  // #11019-A4, Design ack c69874 item 5: money in with no client reads
  // "{category} · no client", and the line is muted except "Uncategorised",
  // which takes the card's ink because it decides whether the payment still
  // needs an invoice.
  test('on a phone a payment card says "no client", and only "Uncategorised" leaves the muted ink', async ({ page }) => {
    const viewport = page.viewportSize();
    test.skip(!viewport || viewport.width >= 640, 'phone layout only');
    await open(page, newFake({
      payments: [
        pay({
          id: 1, transaction_id: 'U-1', source: 'paypal', entry: 'import', paid_on: '2026-10-03T00:00:00Z',
          created_at: '2026-10-04T09:00:00Z', sender_name: 'Mara Esempio', note: 'Portrait', category: 'uncategorised', gross_cents: 45000,
        }),
        pay({
          id: 2, transaction_id: 'O-2', source: 'paypal', entry: 'import', paid_on: '2026-08-10T00:00:00Z',
          created_at: '2026-08-11T09:00:00Z', sender_name: 'Kiosk Esempio', note: 'Refund of a deposit', category: 'other', gross_cents: 2000,
        }),
      ],
      expenses: [],
    }));
    const line = (txn: string) => page.locator(`.payment-card[data-txn="${txn}"] [data-test="row-category-client"]`);
    // With no invoice and no Generate button, the invoice state ends the
    // line (system_3 #11020, design ruling c73504 item 1).
    await expect(line('U-1')).toHaveText('Uncategorised\u00a0· no client\u00a0· Not invoiced');
    await expect(line('O-2')).toHaveText('Other\u00a0· no client\u00a0· No invoice needed');
    // The probe sits on the card, not inside the muted line: the muted token
    // is relative to the ink it inherits, so inside the line it would read
    // muted twice over.
    const ink = (sel: string, token: string) =>
      page.locator(sel).first().evaluate((el, t) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${t})`;
        el.closest('.payment-card')!.appendChild(probe);
        const want = getComputedStyle(probe).color;
        probe.remove();
        return { got: getComputedStyle(el).color, want };
      }, token);
    const open1 = await ink('.payment-card[data-txn="U-1"] [data-test="row-category"]', '--text-body');
    expect(open1.got).toBe(open1.want);
    const other = await ink('.payment-card[data-txn="O-2"] [data-test="row-category"]', '--text-muted');
    expect(other.got).toBe(other.want);
    const client = await ink('.payment-card[data-txn="U-1"] [data-test="row-client"]', '--text-muted');
    expect(client.got).toBe(client.want);
    expect(open1.got).not.toBe(other.got);
  });
});

/** #10631 (§3.143 Decision 4): one selection feeds every action, each
 *  enabled by its own condition. Set category acts on one direction at a
 *  time; "Remove (N)" arms to "Remove N transactions" before it acts; a row on an
 *  issued invoice cannot be selected. The selection is keyed by row
 *  (`p<id>` / `e<id>`), because payment and expense ids share one number
 *  space (security c66333 on system_3 #10630, carried in c66336). */

const bulkCategory = (page: Page) => page.locator('[data-test="bulk-category"]');
const bulkRemove = (page: Page) => page.locator('[data-test="bulk-remove"]');
// Below 640px the trigger's visible text is the short form ("Set category
// (N)"); above it, the words stay ("Set category of N selected"). These
// tests are about the count a write touches, not the phone bar's own
// layout (system_3 #11371's own suite covers that), so either form passes.
const setCategoryText = (n: number) => new RegExp(`Set category \\(?(?:of )?${n}(?: selected|\\))`);
const select = (page: Page, txn: string) => row(page, txn).locator('[data-test="payment-select"]').getByRole('checkbox');
// The list folds by month, newest open (§3.145, system_3 #10636). These cases
// are about the selection across the whole fixture, so they open every month.
const openAllMonths = async (page: Page) => {
  // One at a time, re-reading the set: opening a month takes it out of it.
  const folded = page.locator('[data-test="ledger-group"]:not([open]) > [data-test="ledger-group-summary"]');
  for (let left = await folded.count(); left > 0; left = await folded.count()) await folded.first().click();
  await expect(page.locator('[data-test="ledger-group"]:not([open])')).toHaveCount(0);
};
const sent = (fake: Fake, method: string, pattern: RegExp) => fake.requests.filter((r) => r.method === method && pattern.test(r.path));

async function bulkOptions(page: Page): Promise<string[]> {
  await bulkCategory(page).click();
  const labels = await page.getByRole('option').allTextContents();
  await page.keyboard.press('Escape');
  return labels.map((l) => l.trim());
}

test.describe('#10631 Transactions: selection actions for both directions', () => {
  test('a selection of money in and money out cannot set a category, and says why', async ({ page }) => {
    const fake = mixedFake();
    await open(page, fake);
    await openAllMonths(page);
    await select(page, 'M-e2').check();
    await select(page, 'PP-P4').check();

    await expect(bulkCategory(page)).toBeDisabled();
    const hint = page.locator('[data-test="set-category-hint"]');
    await expect(hint).toHaveText('Choose only In or only Out to set a category');
    await expect(bulkCategory(page)).toHaveAttribute('aria-describedby', 'set-category-hint');
    // Remove still acts on both; Create invoice stays the one primary.
    await expect(bulkRemove(page)).toBeEnabled();
    await expect(bulkRemove(page)).toHaveText('Remove (2)');

    // Money in alone: income categories, written to the payment.
    await select(page, 'M-e2').uncheck();
    await expect(hint).toHaveCount(0);
    await expect(bulkCategory(page)).toBeEnabled();
    expect(await bulkOptions(page)).toEqual(['Uncategorised', 'Paid work', 'Gift', 'Loan', 'Refund', 'Other']);

    // Money out alone: zir expense categories, written to the expense.
    await select(page, 'PP-P4').uncheck();
    await select(page, 'M-e2').check();
    await expect(bulkCategory(page)).toBeEnabled();
    // In the one order, the Edit expense dialog's (system_3 #11567, #12288).
    await expect.poll(() => bulkOptions(page)).toEqual(['Materials and supplies', 'Other', 'Travel']);
    await bulkCategory(page).click();
    await page.getByRole('option', { name: 'Other', exact: true }).click();
    await expect.poll(() => sent(fake, 'PATCH', /^\/invoicing\/(payments|expenses)\//).length).toBe(1);
    const [write] = sent(fake, 'PATCH', /^\/invoicing\/(payments|expenses)\//);
    expect(write.path).toBe('/invoicing/expenses/102');
    expect(JSON.parse(write.body)).toEqual({ category: 'other' });
    await expect(select(page, 'M-e2')).not.toBeChecked();
  });

  // system_3 #12318 review point 6: one payment on a draft, armed, names the
  // way back. Its own test: a tick while armed disarms first, and the bar
  // that gives way moves the next checkbox under the press.
  test('one payment on a draft: the armed Remove says it comes off and that Restore puts it back', async ({ page }) => {
    const fake = mixedFake();
    await open(page, fake);
    await openAllMonths(page);
    await select(page, 'PP-P2').check();
    await bulkRemove(page).click();
    await expect(bulkRemove(page)).toHaveText('Remove 1 transaction');
    await expect(page.locator('[data-test="bulk-remove-consequence"]')).toHaveText('It is also taken off its draft invoice. Restore puts it back.');
    expect(sent(fake, 'POST', /\/remove$/)).toHaveLength(0);
  });

  test('Remove (N) arms to "Remove N transactions", then removes both directions in one go', async ({ page, isMobile }) => {
    const fake = mixedFake();
    await open(page, fake);
    await openAllMonths(page);
    // Below 640px nothing of the bar is on the page while nothing is ticked
    // (system_3 #11371).
    if (!isMobile) {
      await expect(bulkRemove(page)).toHaveText('Remove');
      await expect(bulkRemove(page)).toBeDisabled();
    }

    // PP-P2 is on a draft: the armed button says it comes off, and the way
    // back (system_3 #12318 review point 6).
    await select(page, 'PP-P2').check();
    await select(page, 'M-e2').check();
    await expect(bulkRemove(page)).toHaveText('Remove (2)');
    await bulkRemove(page).click();
    await expect(bulkRemove(page)).toHaveText('Remove 2 transactions');
    await expect(page.locator('[data-test="bulk-remove-consequence"]')).toHaveText('1 of them is also taken off its draft invoice. Restore puts it back.');
    expect(sent(fake, 'POST', /\/remove$/)).toHaveLength(0);

    // A change to the selection disarms it: the count it names is the count it removes.
    await page.waitForTimeout(700); // a press within 600 ms of arming is not taken anywhere (system_3 #12313)
    await select(page, 'M-p3').check();
    await expect(bulkRemove(page)).toHaveText('Remove (3)');
    await select(page, 'M-p3').uncheck();
    await bulkRemove(page).click();
    await expect(bulkRemove(page)).toHaveText('Remove 2 transactions');
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await bulkRemove(page).click();

    await expect.poll(() => sent(fake, 'POST', /\/remove$/).length).toBe(2);
    const [payments, expenses] = sent(fake, 'POST', /\/remove$/);
    expect(payments.path).toBe('/invoicing/payments/remove');
    expect(JSON.parse(payments.body)).toEqual({ ids: [2] });
    expect(expenses.path).toBe('/invoicing/expenses/remove');
    expect(JSON.parse(expenses.body)).toEqual({ ids: [102] });
    await expect.poll(() => txns(page)).toEqual(['N26-E1', 'N26-P1', 'M-p3', 'PP-P4', 'N26-E3']);
    if (!isMobile) await expect(bulkRemove(page)).toHaveText('Remove');
    await expect(page.locator('[data-test="bulk-error"]')).toHaveCount(0);
  });

  test('a row on an issued invoice cannot be selected, so Select all and Remove leave it', async ({ page }) => {
    const fake = mixedFake();
    await open(page, fake);
    await openAllMonths(page);
    await expect(row(page, 'N26-P1').locator('[data-test="payment-select"]')).toHaveCount(0);
    await expect(row(page, 'N26-P1').locator('[data-test="payment-select-gutter"]')).toHaveCount(1);

    await page.locator('[data-test="select-all-shown"]').getByRole('checkbox').check();
    await expect(bulkRemove(page)).toHaveText('Remove (6)');
    await bulkRemove(page).click();
    await expect(bulkRemove(page)).toHaveText('Remove 6 transactions');
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await bulkRemove(page).click();

    await expect.poll(() => sent(fake, 'POST', /\/remove$/).length).toBe(2);
    const [payments, expenses] = sent(fake, 'POST', /\/remove$/);
    expect(JSON.parse(payments.body)).toEqual({ ids: [2, 3, 4] });
    expect(JSON.parse(expenses.body)).toEqual({ ids: [101, 102, 103] });
    await expect.poll(() => txns(page)).toEqual(['N26-P1']);
  });

  test('a refused remove removes nothing and says why', async ({ page }) => {
    const fake = mixedFake();
    fake.refuseRemove = {
      payments: { code: 'payment_on_invoice', message: 'payment PP-P2 is on issued invoice 2026-015; cancel that invoice first' },
    };
    await open(page, fake);
    await select(page, 'PP-P2').check();
    await select(page, 'N26-E1').check();
    await bulkRemove(page).click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await bulkRemove(page).click();

    await expect(page.locator('[data-test="bulk-error"]')).toHaveText(
      'Nothing was removed: payment PP-P2 is on issued invoice 2026-015; cancel that invoice first',
    );
    // The expenses were never sent: nothing half-removed.
    expect(sent(fake, 'POST', /\/expenses\/remove$/)).toHaveLength(0);
    await expect.poll(() => txns(page)).toEqual(NEWEST_FIRST);
    await expect(select(page, 'PP-P2')).toBeChecked();
    await expect(select(page, 'N26-E1')).toBeChecked();
    await expect(bulkRemove(page)).toHaveText('Remove (2)');
  });

  test('a payment and an expense that share an id never select or write each other', async ({ page }) => {
    const fake = newFake({
      payments: [
        pay({
          id: 5, transaction_id: 'PP-P5', source: 'paypal', entry: 'import', paid_on: '2026-10-02T00:00:00Z',
          created_at: '2026-10-02T09:00:00Z', sender_name: 'Mara Esempio', note: 'Portrait', category: 'uncategorised', gross_cents: 30000,
        }),
      ],
      expenses: [
        spend({
          id: 5, transaction_id: 'N26-E5', source: 'n26', entry: 'import', paid_on: '2026-10-01T00:00:00Z',
          created_at: '2026-10-01T09:00:00Z', reference: 'Colorificio Esempio', note: 'Brushes', category: 'travel', amount_cents: 2500,
        }),
      ],
    });
    await open(page, fake);

    await select(page, 'N26-E5').check();
    await expect(select(page, 'PP-P5')).not.toBeChecked();
    await expect(bulkCategory(page)).toContainText(setCategoryText(1));
    await expect(page.locator('[data-test="set-category-hint"]')).toHaveCount(0);
    await bulkCategory(page).click();
    await page.getByRole('option', { name: 'Materials and supplies', exact: true }).click();
    await expect.poll(() => sent(fake, 'PATCH', /^\/invoicing\//).length).toBe(1);
    expect(sent(fake, 'PATCH', /^\/invoicing\//)[0].path).toBe('/invoicing/expenses/5');
    expect(fake.payments[0].category).toBe('uncategorised');

    await select(page, 'N26-E5').check();
    await expect(select(page, 'PP-P5')).not.toBeChecked();
    await bulkRemove(page).click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await bulkRemove(page).click();
    await expect.poll(() => sent(fake, 'POST', /\/remove$/).length).toBe(1);
    const [removal] = sent(fake, 'POST', /\/remove$/);
    expect(removal.path).toBe('/invoicing/expenses/remove');
    expect(JSON.parse(removal.body)).toEqual({ ids: [5] });
    await expect.poll(() => txns(page)).toEqual(['PP-P5']);
    expect(fake.payments[0].removed_at).toBeNull();
  });
});

/** #11019-A2 (Design ack c69874 item 1, amending §3.143 Decision 2 below
 *  640px): on a phone the four ways in fold behind one "Add or import"
 *  disclosure, so the first screen goes to the payments. It is open by
 *  itself only while the list is empty, and the import-state region stays
 *  outside it. Invented records only. */
test.describe('#11019-A2 on a phone the ways in fold behind "Add or import"', () => {
  test.beforeEach(({ page }) => {
    const viewport = page.viewportSize();
    test.skip(!viewport || viewport.width >= 640, 'phone layout only');
  });

  test('with rows, the fold is closed: one full-width line, 44px or more, and the four ways in hidden', async ({ page }) => {
    await open(page, mixedFake());
    const fold = page.locator('details[data-test="ways-in-fold"]');
    await expect(fold).not.toHaveAttribute('open', '');
    const summary = fold.locator('[data-test="ways-in-summary"]');
    await expect(summary).toHaveText('Add or import');
    const box = (await summary.boundingBox())!;
    const head = (await page.locator('.panel-head').boundingBox())!;
    expect(box.height, 'summary at least 44px').toBeGreaterThanOrEqual(44);
    expect(Math.abs(box.width - head.width), 'summary full width').toBeLessThanOrEqual(1);
    for (const [id] of WAYS_IN) await expect(page.locator(`[data-test="${id}"]`)).toBeHidden();
    // The caret turns when open: the global .fold-summary marker.
    const caret = () => summary.evaluate((el) => getComputedStyle(el, '::before').transform);
    const closedCaret = await caret();
    await summary.click();
    await expect(fold).toHaveAttribute('open', '');
    await expect.poll(caret).not.toBe(closedCaret);
    const buttons = fold.locator('.ways-in button');
    await expect(buttons).toHaveText(WAYS_IN.map(([, label]) => label));
    for (const [id] of WAYS_IN) await expect(page.locator(`[data-test="${id}"]`)).toBeVisible();
  });

  test('opened, each way in still reaches its dialog or its file input', async ({ page }) => {
    await open(page, mixedFake());
    await openWaysIn(page);
    await page.locator('[data-test="manual-new"]').click();
    await expect(page.getByRole('dialog', { name: 'Enter payment by hand' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Enter payment by hand' })).toBeHidden();
    const [paypal] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-test="payments-import"]').click()]);
    expect(await paypal.element().getAttribute('data-test')).toBe('payments-file');
    const [n26] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-test="n26-import"]').click()]);
    expect(await n26.element().getAttribute('data-test')).toBe('n26-file-input');
  });

  test('with no rows at all, the fold renders open: adding is the only next step', async ({ page }) => {
    await open(page, newFake());
    await expect(page.locator('details[data-test="ways-in-fold"]')).toHaveAttribute('open', '');
    for (const [id] of WAYS_IN) await expect(page.locator(`[data-test="${id}"]`)).toBeVisible();
  });

  test('the first row entered by hand does not shut the fold under the person', async ({ page }) => {
    await open(page, newFake());
    await page.locator('[data-test="expense-new"]').click();
    await page.locator('[data-test="expense-date"]').fill('2026-07-20');
    await page.locator('[data-test="expense-amount"]').fill('45,99');
    await page.getByRole('combobox', { name: 'Category' }).click();
    await page.getByRole('option', { name: 'materials and supplies' }).click();
    await page.locator('[data-test="expense-save"]').click();
    await expect(page.getByRole('dialog', { name: 'Enter expense by hand' })).toBeHidden();
    await expect(page.locator('[data-test="expense-row"]')).toHaveCount(1);
    await expect(page.locator('details[data-test="ways-in-fold"]')).toHaveAttribute('open', '');
  });

  test('an import failure shows with the fold closed: it is never folded away', async ({ page }) => {
    await open(page, mixedFake());
    const fold = page.locator('details[data-test="ways-in-fold"]');
    await expect(fold).not.toHaveAttribute('open', '');
    const pdf = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 invented') });
    await page.locator('[data-test="n26-file-input"]').setInputFiles(Array.from({ length: 11 }, (_, i) => pdf(`f${i}.pdf`)));
    await expect(fold).not.toHaveAttribute('open', '');
    await expect(page.locator('[data-test="import-error"]')).toBeVisible();
    await expect(page.locator('[data-test="import-error"]')).toHaveText('Choose at most 10 files at a time.');
    await expect(fold.locator('[data-test="import-error"]')).toHaveCount(0);
  });
});

test('#11019-A2 at 640px and up the ways in are not folded', async ({ page }) => {
  const viewport = page.viewportSize();
  test.skip(!viewport || viewport.width < 640, 'desktop layout only');
  await open(page, mixedFake());
  await expect(page.locator('[data-test="ways-in-fold"]')).toHaveJSProperty('tagName', 'DIV');
  await expect(page.locator('[data-test="ways-in-summary"]')).toHaveCount(0);
  for (const [id] of WAYS_IN) await expect(page.locator(`[data-test="${id}"]`)).toBeVisible();
});

// system_3 #11020 (UX walk AM3; D2; design ack c73490): "which payments have
// I not invoiced yet?" Every payment states its invoice in words; each state
// is a filter with its count; Select all says what it selects and out of how
// many. invoiceFake adds to mixedFake a Paid-work payment with no invoice
// (PP-P5), an Uncategorised one (M-p6) and a second issued one (N26-P7):
// Not invoiced PP-P5, M-p6; Draft PP-P2 (Paid work); Invoiced N26-P1, N26-P7;
// No invoice needed M-p3 (Gift), PP-P4 (Other).
const invoiceFake = () => {
  const f = mixedFake();
  f.payments.push(
    pay({
      id: 5, transaction_id: 'PP-P5', source: 'paypal', entry: 'import', paid_on: '2026-10-20T00:00:00Z',
      created_at: '2026-10-21T09:00:00Z', sender_name: 'Atelier Esempio', note: 'Poster series', category: 'paid_work', client_id: 1, gross_cents: 30000,
    }),
    pay({
      id: 6, transaction_id: 'M-p6', source: 'manual', entry: 'manual', method: 'cash', paid_on: '2026-10-21T00:00:00Z',
      created_at: '2026-10-21T18:00:00Z', sender_name: 'Nachbar Esempio', note: 'Cash', category: 'uncategorised', gross_cents: 4000,
    }),
    pay({
      id: 7, transaction_id: 'N26-P7', source: 'n26', entry: 'import', paid_on: '2026-08-20T00:00:00Z',
      created_at: '2026-08-21T09:00:00Z', sender_name: 'Galerie Nord', note: 'Mural, August', category: 'paid_work', client_id: 1,
      gross_cents: 90000, on_invoice: true, on_issued_invoice: true, invoice: { id: 3, status: 'issued', invoice_number: '2026-005' },
    }),
  );
  return f;
};
const invoiceFilter = (page: Page) => page.locator('[data-test="invoice-filter"]');
async function invoiceFilterOptions(page: Page): Promise<string[]> {
  await invoiceFilter(page).click();
  const labels = await page.getByRole('option').allTextContents();
  await page.keyboard.press('Escape');
  return labels.map((l) => l.trim());
}
async function pickInvoiceFilter(page: Page, label: string): Promise<void> {
  await invoiceFilter(page).click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

test.describe('#11020 Transactions says which payments are not invoiced', () => {
  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    test(`at ${w}px every payment states its invoice in words, and an expense none`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await open(page, invoiceFake());
      await openAllMonths(page);
      const state = (txn: string) => row(page, txn).locator('[data-test="row-invoice"], [data-test="row-invoice-state"]');
      await expect(state('N26-P1')).toHaveText('Invoice 2026-014');
      await expect(state('PP-P2')).toHaveText('Draft');
      await expect(state('PP-P5')).toHaveText('Not invoiced');
      await expect(state('M-p6')).toHaveText('Not invoiced');
      await expect(state('M-p3')).toHaveText('No invoice needed');
      await expect(state('PP-P4')).toHaveText('No invoice needed');
      // "Not invoiced" is the open item, in body ink; "No invoice needed" is muted.
      const ink = (txn: string) => row(page, txn).locator('[data-test="row-invoice-state"]').evaluate((el) => getComputedStyle(el).color);
      const body = await page.evaluate(() => getComputedStyle(document.body).color);
      expect(await ink('PP-P5')).toBe(body);
      expect(await ink('M-p3')).not.toBe(body);
      for (const txn of ['M-e2', 'N26-E1', 'N26-E3']) await expect(row(page, txn).locator('[data-test="row-invoice-state"]')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }

  test('each invoice state is a filter with its count, every month counted, and shows exactly those payments', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, invoiceFake());
    // Counted across every month, folded or not: only October is open here.
    expect(await invoiceFilterOptions(page)).toEqual(['All invoice statuses', 'Not invoiced (2)', 'Draft (1)', 'Invoiced (2)', 'No invoice needed (2)']);
    await pickInvoiceFilter(page, 'Not invoiced (2)');
    await expect.poll(() => txns(page)).toEqual(['M-p6', 'PP-P5']);
    await pickInvoiceFilter(page, 'No invoice needed (2)');
    await expect.poll(() => txns(page)).toEqual(['M-p3', 'PP-P4']);
    // The counts follow the category filter, and a zero is said.
    await pickInvoiceFilter(page, 'All invoice statuses');
    await pickCategory(page, 'Gift', 'In');
    expect(await invoiceFilterOptions(page)).toEqual(['All invoice statuses', 'Not invoiced (0)', 'Draft (0)', 'Invoiced (0)', 'No invoice needed (1)']);
  });

  test('money out has no invoice, so the filter is not offered under Out and resets', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, invoiceFake());
    await pickInvoiceFilter(page, 'Draft (1)');
    await expect.poll(() => txns(page)).toEqual(['PP-P2']);
    await page.locator('[data-test="direction-filter"]').getByText('Out', { exact: true }).click();
    await expect(invoiceFilter(page)).toHaveCount(0);
    await expect.poll(() => txns(page)).toEqual(['N26-E1', 'M-e2', 'N26-E3']);
    await page.locator('[data-test="direction-filter"]').getByText('All', { exact: true }).click();
    await expect(invoiceFilter(page)).toContainText('All invoice statuses');
  });

  test('Select all says what it selects and out of how many, on one line, in every case', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, invoiceFake());
    const all = page.locator('[data-test="select-all-shown"]');
    const note = page.locator('[data-test="select-all-note"]');
    // Only October is open: five rows, one invoiced (the singular).
    await expect(all).toContainText(/^Select all 4 of 5 shown\s· 1 invoiced$/);
    await expect(note).toHaveCount(0);
    // Every month open: two invoiced (the plural reads the same).
    await openAllMonths(page);
    await expect(all).toContainText(/^Select all 8 of 10 shown\s· 2 invoiced$/);
    // Every shown row selectable.
    await pickInvoiceFilter(page, 'Not invoiced (2)');
    await expect(all).toContainText(/^Select all 2 shown$/);
    await expect(note).toHaveCount(0);
    // None selectable: no checkbox, and the line says why.
    await pickInvoiceFilter(page, 'Invoiced (2)');
    await expect(all.getByRole('checkbox')).toHaveCount(0);
    await expect(note).toHaveText('All 2 shown are invoiced, so none can be selected.');
  });

  test('at 390 a card with no Generate button ends its category line with its state', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, invoiceFake());
    await openAllMonths(page);
    await expect(row(page, 'M-p6').locator('[data-test="row-category-client"]')).toHaveText(/^Uncategorised\s· no client\s· Not invoiced$/);
    await expect(row(page, 'M-p3').locator('[data-test="row-category-client"]')).toHaveText(/^Gift\s· no client\s· No invoice needed$/);
    // The Paid-work card's state shares its Generate line instead.
    await expect(row(page, 'PP-P5').locator('.card-generate-row [data-test="row-invoice-state"]')).toHaveText('Not invoiced');
    await expect(row(page, 'PP-P5').locator('[data-test="row-category-client"] [data-test="row-invoice-state"]')).toHaveCount(0);
  });

  test('at 390x844 the Invoice filter is on the first screen, under the strip and the category', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, invoiceFake());
    const inv = (await invoiceFilter(page).boundingBox())!;
    const cat = (await page.locator('[data-test="category-filter"]').boundingBox())!;
    const dir = (await page.locator('[data-test="direction-filter"]').boundingBox())!;
    const card = (await page.locator('[data-test="payment-row"], [data-test="expense-row"]').first().boundingBox())!;
    console.log(`#11020 390: direction y ${dir.y}, category y ${cat.y}, invoice filter y ${inv.y} h ${inv.height}, first card y ${card.y}`);
    expect(Math.abs(cat.y - dir.y), 'category stays beside the strip').toBeLessThan(dir.height);
    expect(inv.y).toBeGreaterThanOrEqual(cat.y + cat.height - 1);
    expect(inv.y + inv.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

// system_3 #12286 (review #11498 W1-7, D1-1, D2-7, D2-8, D1-9; design
// rulings c81378, c81385 and c81392): the selection bar says what Flowah can do with
// the ticked rows, in its buttons' words, without covering the list. Each
// reason stands under its own control; below 640px an invoice row no button
// can act from is not drawn, a selection of both kinds keeps Set category's
// caption alone, the pair has no lead line, and an armed Remove hides every
// reason line. From 640px the hints reserve two lines, so a tick never moves
// the list.
test.describe('#12286 the selection bar on Transactions', () => {
  // mixedFake with two Paid-work payments not yet invoiced.
  const barFake = () => {
    const f = mixedFake();
    f.payments.push(
      pay({
        id: 5, transaction_id: 'PP-P5', source: 'paypal', entry: 'import', paid_on: '2026-10-20T00:00:00Z',
        created_at: '2026-10-21T09:00:00Z', sender_name: 'Tomasz Zielinski', note: 'Poster', category: 'paid_work', client_id: 1, gross_cents: 20000,
      }),
      pay({
        id: 6, transaction_id: 'PP-P6', source: 'paypal', entry: 'import', paid_on: '2026-10-22T00:00:00Z',
        created_at: '2026-10-23T09:00:00Z', sender_name: 'Lena Maier', note: 'Logo', category: 'paid_work', client_id: 1, gross_cents: 30000,
      }),
    );
    return f;
  };
  // With a Paid-work payment in US dollars: Create is held by #12258's line.
  const dollarFake = () => {
    const f = barFake();
    f.payments.push(pay({
      id: 10, transaction_id: 'PP-P10', source: 'paypal', entry: 'import', paid_on: '2026-10-26T00:00:00Z', currency: 'USD',
      created_at: '2026-10-27T09:00:00Z', sender_name: 'Studio Esempio', note: 'Cover', category: 'paid_work', client_id: 1, gross_cents: 15000,
    }));
    return f;
  };
  const bar = (page: Page) => page.locator('[data-test="selection-bar"]');
  const createInvoice = (page: Page) => page.locator('[data-test="create-invoice"]');
  const generate = (page: Page) => page.locator('[data-test="generate-selected"]');
  const lead = (page: Page) => page.locator('[data-test="bar-pair-lead"]');
  const hint = (page: Page, id: string) => page.locator(`[data-test="${id}"]`);
  // Every reason line and the lead, as "data-test=text", in the order drawn.
  const lines = (page: Page) =>
    page.locator('.create__hints p, [data-test="bar-pair-lead"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-test')}=${(e.textContent || '').trim()}`));
  const tickAll = async (page: Page, ids: string[]) => {
    if (ids.length === 0) await page.locator('[data-test="select-all-shown"]').getByRole('checkbox').check();
    for (const id of ids) await select(page, id).check();
  };
  const SET_CATEGORY = 'set-category-hint=Choose only In or only Out to set a category';

  // The states of the task and of the rulings, with what the phone bar says.
  // No ids is Select all: five payments (two of them not Paid work) and three
  // expenses. The top bar is a fixed 58px over the bar (task acceptance).
  // `held` is a line that says why a drawn button does not act, or what a
  // press will also do: the cap binds the bar without it (c81392 item 2).
  const STATES: { name: string; ids: string[]; arm?: boolean; fake?: () => Fake; held?: string; phone: string[] }[] = [
    { name: 'one payment', ids: ['PP-P5'], phone: [] },
    { name: 'one expense', ids: ['M-e2'], phone: [] },
    { name: 'three, one not Paid work', ids: ['PP-P5', 'PP-P6', 'M-p3'], phone: ['create-invoice-hint=1 of the 3 selected is not Paid work: Oma Esempio, €50.00. Deselect it to invoice these.'] },
    { name: 'a payment and an expense', ids: ['PP-P5', 'M-e2'], phone: [SET_CATEGORY] },
    { name: 'Select all', ids: [], phone: [SET_CATEGORY] },
    { name: 'a payment and an expense, Remove armed', ids: ['PP-P5', 'M-e2'], arm: true, phone: [] },
    { name: 'two Paid work', ids: ['PP-P5', 'PP-P6'], phone: [] },
    {
      name: 'three Paid work, one on a draft', ids: ['PP-P5', 'PP-P6', 'PP-P2'], held: 'create-invoice-hint',
      phone: ['create-invoice-hint=1 of the 3 is on a draft. For 1 invoice, delete that draft from its “Draft” link.'],
    },
    {
      name: 'three Paid work, one on a draft, Remove armed', ids: ['PP-P5', 'PP-P6', 'PP-P2'], arm: true, held: 'bulk-remove-consequence',
      phone: ['bulk-remove-consequence=1 of them is also taken off its draft invoice. Restore puts it back.'],
    },
    {
      name: 'two Paid work in two currencies', ids: ['PP-P5', 'PP-P10'], fake: dollarFake, held: 'create-currency-hint',
      phone: ['create-currency-hint=The 2 selected are in different currencies (€ and US$), so they cannot go on one invoice.'],
    },
  ];
  // A line's block in the bar's column: its box, its margins and the bar's
  // gap above it; and its count of line boxes.
  const block = (page: Page, id: string) =>
    hint(page, id).evaluate((el) => {
      const cs = getComputedStyle(el);
      const gap = parseFloat(getComputedStyle(el.closest('[data-test="selection-bar"]')!).rowGap) || 0;
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      return { height: el.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom) + gap, lines };
    });

  for (const [width, height] of [[390, 844], [360, 740]] as const) {
    // One test per state: a short test per state keeps WebKit inside its
    // timeout, and a failure names its state.
    for (const state of STATES) test(`at ${width}×${height}, ${state.name}: the bar and the top bar stay within a quarter of the screen, a held button's reason aside`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const cap = Math.floor(height / 4);
      await open(page, (state.fake ?? barFake)());
      await openAllMonths(page);
      await tickAll(page, state.ids);
      if (state.arm) await bulkRemove(page).click();
      await expect(bar(page)).toBeVisible();
      await expect.poll(() => lines(page), state.name).toEqual(state.phone);
      // No lead line over the pair at any phone width (c81392 item 1).
      await expect(lead(page)).toHaveCount(0);
      const covered = (await bar(page).boundingBox())!.height + 58;
      let bound = covered;
      let note = '';
      if (state.held) {
        const held = await block(page, state.held);
        expect(held.lines, `${state.name}: the held line is at most two lines`).toBeLessThanOrEqual(2);
        bound = covered - held.height;
        note = `, without its ${held.lines}-line reason ${Math.round(bound * 10) / 10}`;
      }
      console.log(`#12286 ${width}x${height} ${state.name}: bar + 58 = ${Math.round(covered * 10) / 10}${note} (cap ${cap})`);
      test.info().annotations.push({ type: 'bar-height', description: `${width}×${height} ${state.name}: bar + 58 = ${Math.round(covered * 10) / 10}${note} (cap ${cap})` });
      expect(bound, `${state.name}: bar + top bar${state.held ? ', less the held line' : ''}`).toBeLessThanOrEqual(cap);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), state.name).toBe(true);
    });
  }

  test('on a phone, an invoice row no button can act from is not drawn, and Set category\'s reason is its own', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, barFake());
    await openAllMonths(page);
    // One payment: the primary alone, no lead line.
    await select(page, 'PP-P5').check();
    await expect(generate(page)).toHaveText('Generate invoice');
    await expect(createInvoice(page)).toHaveCount(0);
    await expect(lead(page)).toHaveCount(0);
    // A row that is not Paid work: no button can act, so neither is drawn,
    // and the reason uses the phone's words.
    await select(page, 'M-p3').check();
    await expect(generate(page)).toHaveCount(0);
    await expect(createInvoice(page)).toHaveCount(0);
    await expect(lead(page)).toHaveCount(0);
    await expect(hint(page, 'create-invoice-hint')).toHaveText('1 of the 2 selected is not Paid work: Oma Esempio, €50.00. Deselect it to invoice these.');
    // Deselecting it brings the row back on the same tick.
    await select(page, 'M-p3').uncheck();
    await expect(generate(page)).toHaveText('Generate invoice');
    await expect(hint(page, 'create-invoice-hint')).toHaveCount(0);
    // An expense makes it a selection of both kinds: Set category's caption
    // alone, pointed at by the trigger (c81385).
    await select(page, 'M-e2').check();
    await expect(hint(page, 'set-category-hint')).toHaveText('Choose only In or only Out to set a category');
    await expect(bulkCategory(page)).toHaveAttribute('aria-describedby', 'set-category-hint');
    await expect(hint(page, 'create-invoice-hint')).toHaveCount(0);
    await expect(generate(page)).toHaveCount(0);
    // Remove armed: no reason line; disarmed, the caption is back.
    await bulkRemove(page).click();
    await expect(page.locator('.create__hints p')).toHaveCount(0);
    await page.waitForTimeout(700); // a press within 600 ms of arming is not taken anywhere (system_3 #12313)
    await select(page, 'M-e2').uncheck();
    await expect(bulkRemove(page)).toHaveText('Remove (1)');
    await select(page, 'M-e2').check();
    await expect(hint(page, 'set-category-hint')).toBeVisible();
  });

  test('from 640px the buttons stay, each reason in the desktop\'s words, and no tick moves the first row', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a desktop width');
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktop: Record<string, string[]> = {
      'one payment': [],
      'one expense': ['create-invoice-hint=This transaction is money out. Only Paid work can be invoiced.'],
      'three, one not Paid work': ['create-invoice-hint=1 of the 3 selected is not Paid work: Oma Esempio, €50.00. Deselect it to create or generate invoices.'],
      'a payment and an expense': [SET_CATEGORY, 'create-invoice-hint=1 of the 2 selected is not Paid work: Deutsche Bahn, -€89.00. Deselect it to create or generate invoices.'],
      'Select all': [SET_CATEGORY, 'create-invoice-hint=5 of the 8 selected are not Paid work. Deselect them to create or generate invoices.'],
      'a payment and an expense, Remove armed': [SET_CATEGORY, 'create-invoice-hint=1 of the 2 selected is not Paid work: Deutsche Bahn, -€89.00. Deselect it to create or generate invoices.'],
      'two Paid work': ['generate-pair-hint=Generate makes one invoice per payment. Create invoice puts all 2 on one.'],
      'three Paid work, one on a draft': ['create-invoice-hint=1 of the 3 selected is already on a draft. To put them on one invoice, delete that draft first: open it from that payment\'s “Draft” link.'],
      'three Paid work, one on a draft, Remove armed': [
        'bulk-remove-consequence=1 of them is also taken off its draft invoice. Restore puts it back.',
        'create-invoice-hint=1 of the 3 selected is already on a draft. To put them on one invoice, delete that draft first: open it from that payment\'s “Draft” link.',
      ],
      'two Paid work in two currencies': ['create-currency-hint=The 2 selected are in different currencies (€ and US$), so they cannot go on one invoice.'],
    };
    for (const state of STATES) {
      await open(page, (state.fake ?? barFake)());
      await openAllMonths(page);
      const first = page.locator(ROWS).first();
      const before = (await first.boundingBox())!.y;
      await tickAll(page, state.ids);
      if (state.arm) await bulkRemove(page).click();
      await expect.poll(() => lines(page), state.name).toEqual(desktop[state.name]);
      expect(Math.abs((await first.boundingBox())!.y - before), `${state.name}: the first row stays`).toBeLessThanOrEqual(1);
      if (state.name === 'one payment') {
        // One payment: the primary alone, with no line (ruling 5; c81378 item 6).
        await expect(generate(page)).toHaveText('Generate invoice');
        await expect(createInvoice(page)).toHaveCount(0);
      } else {
        // Drawn, held or not, from 640px (§3.129 Decision 2).
        await expect(createInvoice(page)).toBeVisible();
      }
    }
    // Not asserted (c81378): a selection of both kinds holding a payment on a
    // draft, with Remove armed, draws three lines. Its height is reported.
    await open(page, barFake());
    await openAllMonths(page);
    const first = page.locator(ROWS).first();
    const before = (await first.boundingBox())!.y;
    await tickAll(page, ['PP-P2', 'M-e2']);
    await bulkRemove(page).click();
    await expect(hint(page, 'bulk-remove-consequence')).toBeVisible();
    const moved = Math.round((await first.boundingBox())!.y - before);
    test.info().annotations.push({ type: 'first-row', description: `1440 a draft payment and an expense, Remove armed: ${(await lines(page)).length} lines, the first row moved ${moved}px` });
  });

  test('from 640px a selection that holds no payment, and one payment that is not Paid work, say why in one sentence', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a desktop width');
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, barFake());
    await openAllMonths(page);
    await select(page, 'M-e2').check();
    await select(page, 'N26-E3').check();
    await expect(hint(page, 'create-invoice-hint')).toHaveText('The 2 selected are money out. Only Paid work can be invoiced.');
    await expect(createInvoice(page)).toBeDisabled();
    await expect(generate(page)).toBeDisabled();
    await select(page, 'M-e2').uncheck();
    await select(page, 'N26-E3').uncheck();
    // "1 of the 1" is retired for every one-row selection (c81378 item 5).
    await select(page, 'M-p3').check();
    await expect(hint(page, 'create-invoice-hint')).toHaveText('This payment is not Paid work. Set its category to Paid work to invoice it.');
  });

  test('the reason names a row as the list does: no name gives the amount and day, a long name is cut', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const f = barFake();
    f.payments.push(
      pay({
        id: 8, transaction_id: 'M-p8', source: 'manual', entry: 'manual', method: 'cash', paid_on: '2026-10-24T00:00:00Z',
        created_at: '2026-10-24T18:00:00Z', sender_name: '', note: '', category: 'gift', gross_cents: 20000,
      }),
      pay({
        id: 9, transaction_id: 'M-p9', source: 'manual', entry: 'manual', method: 'cash', paid_on: '2026-10-25T00:00:00Z',
        created_at: '2026-10-25T18:00:00Z', sender_name: 'Internationale Gesellschaft für Zeitgenössische Kunst', note: '', category: 'gift', gross_cents: 7000,
      }),
    );
    await open(page, f);
    await openAllMonths(page);
    await select(page, 'PP-P5').check();
    await select(page, 'M-p8').check();
    await expect(hint(page, 'create-invoice-hint')).toHaveText('1 of the 2 selected is not Paid work: €200.00 on 24 Oct 2026. Deselect it to invoice these.');
    await select(page, 'M-p8').uncheck();
    // 31 characters, the trailing space dropped, then "…" (c81378 item 4).
    await select(page, 'M-p9').check();
    await expect(hint(page, 'create-invoice-hint')).toHaveText('1 of the 2 selected is not Paid work: Internationale Gesellschaft für…, €70.00. Deselect it to invoice these.');
  });
});

// system_3 #12313 (§3.173 Decision 6): a double tap, two real presses at one
// point 120 ms apart, arms the button and does nothing more; it stays armed
// with its line, and a press after 600 ms acts.
for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`#12313 at ${size.width}: a double tap on Remove (N) arms it and removes nothing`, async ({ page }) => {
    await page.setViewportSize(size);
    const fake = mixedFake();
    await open(page, fake);
    await openAllMonths(page);
    await select(page, 'PP-P2').check();
    await select(page, 'M-e2').check();
    await expect(bulkRemove(page)).toHaveText('Remove (2)');
    expect(await pressTwice(page, bulkRemove(page))).toBeLessThan(600);
    await page.waitForTimeout(300);
    expect(sent(fake, 'POST', /\/remove$/)).toHaveLength(0);
    await expect(bulkRemove(page)).toHaveText('Remove 2 transactions');
    await expect(page.locator('[data-test="bulk-remove-consequence"]')).toHaveText('1 of them is also taken off its draft invoice. Restore puts it back.');
    await pastDeaf(page);
    await bulkRemove(page).click();
    await expect.poll(() => sent(fake, 'POST', /\/remove$/).length).toBe(2);
  });
}
