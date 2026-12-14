import { test, expect, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** Invoices app, system_3 #12411-B1 (#14378): the Book counts the fees taken
 *  from the counted PayPal and N26 payments, as one Out row a month per
 *  provider, in its month heads, period lines, chart and counting line.
 *  Every call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered FIRST so nothing reaches the live server.
 *
 *  The case table is a byte copy of aspirant-server's
 *  server/handlers/testdata/book_fee_cases.json at 030f679 (A1, #14377,
 *  merged), which the server's CSV test runs, so both sides count one way. The names and ids are
 *  invented. With EVIDENCE_DIR set, the §3.90 captures are saved there. */

type Json = Record<string, any>;

const table: { cases: Json[] } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'book_fee_cases.json'), 'utf8'));
const byCase = (name: string) => table.cases.find((c) => c.case === name)!;

const WORK_ONLY = { income: ['paid_work'], expense_all: true, expense: [] };

interface Fake {
  payments: Json[];
  expenses: Json[];
  rows: Json[];
  selection: { income: string[]; expense_all: boolean; expense: string[] };
}

// After every case's day, so every month the table names is one the Book shows.
const AFTER_EVERY_CASE = new Date('2027-02-15T12:00:00Z');
// Case S's today (the table's own): 24 November 2026.
const CASE_S_TODAY = new Date('2026-11-24T12:00:00Z');
const OCTOBER = new Date('2026-10-28T12:00:00Z');

let seq = 0;
const payment = (over: Json = {}) => {
  const id = ++seq;
  return {
    id, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: `FEE${id}`, shown_reference: `FEE${id}`,
    paid_on: '2026-10-03T00:00:00Z', created_at: '2026-10-04T09:00:00Z', currency: 'EUR', gross_cents: 12000, fee_cents: 0, net_cents: 0,
    sender_name: `Payer ${id}`, sender_email: '', note: '', category: 'paid_work', client_id: null,
    invoice: null, on_issued_invoice: false, ...over,
  };
};
const expense = (over: Json = {}) => {
  const id = ++seq;
  return {
    id, source: 'manual', transaction_id: `M-e${id}`, paid_on: '2026-10-09T00:00:00Z', currency: 'EUR', amount_cents: 3000,
    note: 'Paper', category: 'materials and supplies', client_id: null, entry: 'manual', reference: '', ...over,
  };
};

// A case of the table as the fake's book. Its rows follow its first payment.
function caseFake(c: Json): Fake {
  seq = 0; // the same case gives the same ids and names, every time
  const payments = c.payments.map((p: Json) => payment({ ...p, paid_on: `${p.paid_on}T00:00:00Z` }));
  const first = payments[0];
  return {
    payments,
    expenses: c.expenses.map((e: Json) => expense({ ...e, paid_on: `${e.paid_on}T00:00:00Z` })),
    rows: c.rows.map((r: Json, i: number) => ({
      id: 900 + i, transaction_id: r.transaction_id, reference_txn_id: first.transaction_id, kind: r.kind,
      paid_on: `${r.paid_on}T00:00:00Z`, created_at: `${r.paid_on}T10:00:00Z`, currency: 'EUR', amount_cents: r.amount_cents, fee_cents: 0, payment_id: first.id,
    })),
    selection: c.selection,
  };
}

const STARTERS = ['materials and supplies', 'travel', 'other'].map((name, i) => ({ id: i + 1, name, counts_as: 'other', builtin: true, removed_at: null }));

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'A', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [] });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: fake.expenses });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/paypal-rows' && method === 'GET') return json(route, 200, { rows: fake.rows });
    if (path === '/invoicing/book/selection') {
      const isWorkOnly = JSON.stringify(fake.selection) === JSON.stringify(WORK_ONLY);
      return json(route, 200, {
        selection: { preset: isWorkOnly ? 'work_only' : '', changed: false, ...fake.selection },
        presets: [{ id: 'work_only', name: 'Work only', builtin: true, ...WORK_ONLY }],
      });
    }
    if (path === '/invoicing/expense-categories' && method === 'GET') return json(route, 200, { categories: STARTERS });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function openBook(page: Page, fake: Fake, width = 1440): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Book' }).click();
  await expect(page.locator('[data-test="book-panel"]')).toBeVisible();
}

const month = (page: Page, key: string) => page.locator(`[data-test="book-month"][data-group="${key}"]`);
const feeRows = (scope: Page | ReturnType<Page['locator']>) => scope.locator('[data-test="book-row"][data-type="fee"]');

async function openAllMonths(page: Page): Promise<void> {
  const months = page.locator('[data-test="book-month"]');
  for (let i = 0; i < (await months.count()); i += 1) {
    const m = months.nth(i);
    if (!(await m.evaluate((el) => (el as HTMLDetailsElement).open))) await m.locator('[data-test="month-head"]').click();
  }
}

// Every month head with a figure, and its fee rows, as the table writes them:
// { 'YYYY-MM': { in_cents, out_cents, fee_rows: [{ label, what, cents }] } }.
async function bookAsTable(page: Page): Promise<Record<string, Json>> {
  return page.locator('[data-test="book-month"]').evaluateAll((els) => {
    const cents = (t: string | null | undefined) => Math.round(Number(String(t || '').replace(/[^0-9.]/g, '')) * 100);
    const out: Record<string, Json> = {};
    for (const el of els) {
      const head = el.querySelector('[data-test="month-head"]');
      const inCents = cents(head?.querySelector('[data-test="total-in"]')?.textContent);
      const outCents = cents(head?.querySelector('[data-test="total-out"]')?.textContent);
      if (!inCents && !outCents) continue;
      const fees = [...el.querySelectorAll('[data-test="book-row"][data-type="fee"]')].map((r) => {
        const desc = (r.querySelector('[data-test="book-row-description"]')?.textContent || '').replace(/\s+/g, ' ').trim();
        const [label, what] = desc.split(' · ');
        return { label, what, cents: cents(r.querySelector('.out-amount')?.textContent) };
      });
      out[el.getAttribute('data-group') || ''] = { in_cents: inCents, out_cents: outCents, fee_rows: fees };
    }
    return out;
  });
}

test.describe('#14378 every case in the shared table, through the page', () => {
  test.skip(({ isMobile }) => isMobile, 'one width is enough for the sums');

  test('the table holds cases A to T', () => {
    expect(table.cases.map((c) => c.case).sort()).toEqual('ABCDEFGHIJKLMNOPQRST'.split(''));
  });

  // Case I is the server's alone: the payments list never hands the page a
  // removed payment, so a fake cannot test it.
  for (const c of table.cases.filter((x) => x.case !== 'I')) {
    test(`case ${c.case}: the month heads and fee rows are the table's`, async ({ page }) => {
      await page.clock.setFixedTime(AFTER_EVERY_CASE);
      await openBook(page, caseFake(c));
      if (Object.keys(c.months).length) await expect(page.locator('[data-test="book-month"]').first()).toBeVisible();
      await openAllMonths(page);
      const want = Object.fromEntries(Object.entries(c.months as Record<string, Json>).map(([k, m]) => [k, {
        in_cents: m.in_cents, out_cents: m.out_cents, fee_rows: m.fee_rows.map((f: Json) => ({ label: f.label, what: f.what, cents: f.cents })),
      }]));
      expect(await bookAsTable(page)).toEqual(want);
    });
  }
});

test.describe('#14378 the fee row', () => {
  for (const width of [390, 1440]) {
    test(`case D at ${width}: last in October, "PayPal fees · taken from 2 payments", Follows its payments, Oct 2026, -€4.69`, async ({ page }) => {
      await page.clock.setFixedTime(OCTOBER);
      await openBook(page, caseFake(byCase('D')), width);
      const oct = month(page, '2026-10');
      await expect(oct.locator('[data-test="total-out"]')).toHaveText('Out €34.69');
      await expect(oct.locator('[data-test="total-result"]')).toHaveText('Result €135.31');
      const rows = oct.locator('[data-test="book-row"]');
      await expect(rows).toHaveCount(5);
      const fee = rows.last();
      await expect(fee).toHaveAttribute('data-type', 'fee');
      await expect(feeRows(oct)).toHaveCount(1);
      if (width < 640) {
        await expect(fee.locator('[data-test="book-card-who"]')).toHaveText('PayPal fees');
        await expect(fee.locator('[data-test="book-card-what"]')).toHaveText('taken from 2 payments');
        await expect(fee.locator('[data-test="book-card-category"]')).toHaveText('Follows its payments');
        await expect(fee.locator('[data-test="book-card-date-line"]')).toHaveText('Oct 2026');
        await expect(fee.locator('.out-amount')).toHaveText('-€4.69');
      } else {
        await expect(fee.locator('[data-test="book-row-description"]')).toHaveText(/^\s*PayPal fees · taken from 2 payments\s*$/);
        await expect(fee.locator('td').nth(0)).toHaveText('Oct 2026');
        await expect(fee).toContainText('Follows its payments');
        await expect(fee.locator('.out-amount')).toHaveText('-€4.69');
        await expect(fee.locator('.in-amount')).toHaveCount(0);
      }
      // The page is never wider than the screen.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });

    test(`at ${width} the fee row opens nothing: no Edit, no Receipt, not a button`, async ({ page }) => {
      await page.clock.setFixedTime(OCTOBER);
      await openBook(page, caseFake(byCase('D')), width);
      const fee = feeRows(month(page, '2026-10'));
      await expect(fee).toHaveCount(1);
      await expect(fee.locator('button, [role="button"], a')).toHaveCount(0);
      await expect(fee).not.toContainText('Edit');
      await expect(fee).not.toContainText('Receipt');
      await expect(fee.locator('[data-test="card-door"]')).toHaveCount(0);
      await fee.click();
      await fee.press('Enter').catch(() => {});
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      // The payment's own row still opens its dialog.
      await month(page, '2026-10').locator('[data-test="book-row"][data-type="in"]').first().locator(width < 640 ? '[data-test="card-body"]' : '[data-test="book-row-edit"]').click();
      await expect(page.getByRole('dialog')).toHaveCount(1);
    });
  }

  test('case S: the month counts both fees, the period lines only the fee of the payment up to today, the chart counts the month', async ({ page }) => {
    await page.clock.setFixedTime(CASE_S_TODAY);
    await openBook(page, caseFake(byCase('S')));
    const nov = month(page, '2026-11');
    await expect(nov.locator('[data-test="month-head"]')).toContainText(/In €200\.00\s*Out €5\.90\s*Result €194\.10/);
    await expect(feeRows(nov).locator('[data-test="book-row-description"]')).toHaveText(/PayPal fees · taken from 2 payments/);
    await expect(feeRows(nov).locator('.out-amount')).toHaveText('-€5.90');
    await expect(page.locator('[data-test="book-period-quarter"]')).toHaveText(/This quarter, Q4 2026\s*In €80\.00\s*Out €2\.41\s*Result €77\.59/);
    await expect(page.locator('[data-test="book-period-year"]')).toHaveText(/Year to date, 2026\s*In €80\.00\s*Out €2\.41\s*Result €77\.59/);
    const chart = page.locator('[data-test="book-chart"]');
    await expect(chart).toHaveAttribute('data-labels', /Nov/);
    const labels = (await chart.getAttribute('data-labels'))!.split(',');
    const expenses = (await chart.getAttribute('data-expenses'))!.split(',');
    expect(expenses[labels.findIndex((l) => /Nov/.test(l))]).toBe('5.9');
  });

  test('case E: "N26 fees" stands after "PayPal fees"', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    await openBook(page, caseFake(byCase('E')));
    const fees = feeRows(month(page, '2026-10'));
    await expect(fees).toHaveCount(2);
    await expect(fees.nth(0).locator('[data-test="book-row-description"]')).toHaveText(/PayPal fees · taken from 1 payment$/);
    await expect(fees.nth(0).locator('.out-amount')).toHaveText('-€3.49');
    await expect(fees.nth(1).locator('[data-test="book-row-description"]')).toHaveText(/N26 fees · taken from 1 payment$/);
    await expect(fees.nth(1).locator('.out-amount')).toHaveText('-€1.50');
  });

  test('a payment in dollars with a fee is listed as not counted, and its fee is in no row', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    const fake = caseFake(byCase('A'));
    fake.payments.push(payment({ paid_on: '2026-10-05T00:00:00Z', currency: 'USD', gross_cents: 5000, fee_cents: -200 }));
    await openBook(page, fake);
    const oct = month(page, '2026-10');
    await expect(oct.locator('[data-test="book-row-not-counted"]')).toHaveCount(1);
    await expect(feeRows(oct).locator('[data-test="book-row-description"]')).toHaveText(/PayPal fees · taken from 1 payment$/);
    await expect(feeRows(oct).locator('.out-amount')).toHaveText('-€3.49');
    await expect(oct.locator('[data-test="total-out"]')).toHaveText('Out €3.49');
  });

  test('case T: under a selection that counts no expenses, the fee counts and the line says so', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    await openBook(page, caseFake(byCase('T')));
    const oct = month(page, '2026-10');
    await expect(oct.locator('[data-test="month-head"]')).toContainText(/In €120\.00\s*Out €3\.49\s*Result €116\.51/);
    await expect(feeRows(oct).locator('.out-amount')).toHaveText('-€3.49');
    await expect(page.locator('[data-test="book-counting-line"]')).toHaveText(/, and no expenses\.$/);
    await expect(page.locator('[data-test="book-fees-sentence"]')).toHaveText('Fees taken from those payments count as money out.');
  });
});

test.describe('#14378 the counting line', () => {
  test.skip(({ isMobile }) => isMobile, 'one width is enough for the line');

  test('the fee sentence is second, before the Uncategorised one, while a fee is counted', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    const fake = caseFake(byCase('A'));
    fake.payments.push(payment({ category: 'uncategorised', fee_cents: -100 }));
    await openBook(page, fake);
    const order = await page.locator('.counting__line > span').evaluateAll((els) => els.map((e) => e.getAttribute('data-test')));
    expect(order).toEqual(['book-counting-line', 'book-fees-sentence', 'book-uncategorised']);
  });

  test('a guard: a book whose payments carry no fee has no fee row and no sentence', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    const c = JSON.parse(JSON.stringify(byCase('D')));
    for (const p of c.payments) p.fee_cents = 0;
    await openBook(page, caseFake(c));
    await expect(month(page, '2026-10').locator('[data-test="month-head"]')).toContainText('Out €30.00');
    await expect(feeRows(page)).toHaveCount(0);
    await expect(page.locator('[data-test="book-fees-sentence"]')).toHaveCount(0);
  });

  test('a guard: Transactions shows no fee row', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    await openBook(page, caseFake(byCase('D')));
    await page.getByRole('tab', { name: 'Transactions' }).click();
    await expect(page.locator('[data-test="payment-row"]').first()).toBeVisible();
    await expect(page.locator('[data-test="payments-panel"]')).not.toContainText('PayPal fees');
  });

  test("the PDF's count of entries leaves the fee row out", async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    await openBook(page, caseFake(byCase('D')));
    await expect(feeRows(page)).toHaveCount(1);
    await expect(page.locator('[data-test="book-pdf-caption"]')).toContainText('4 entries');
  });

  // B2 (#14379): the PDF the button makes holds the tab's fee row, last in
  // its month, in the file's German, and its totals include it; the caption
  // still counts the dated rows only.
  test('#14379 the PDF of case D: the fee row last in October, the totals and the sentence', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    await openBook(page, caseFake(byCase('D')));
    await expect(month(page, '2026-10')).toBeVisible();
    await expect(page.locator('[data-test="book-pdf-caption"]')).toContainText('4 entries');
    await page.evaluate(() => {
      document.addEventListener('book-pdf', (e) => { (window as any).__bookPdf = JSON.stringify((e as CustomEvent).detail); }, { once: true });
    });
    const done = page.waitForEvent('download');
    await page.locator('[data-test="book-pdf"]').click();
    await done;
    const doc = JSON.parse(await page.evaluate(() => (window as any).__bookPdf)).doc;
    const text = (c: Json) => (Array.isArray(c.text) ? c.text.map((t: any) => (typeof t === 'string' ? t : t.text)).join('') : c.text);
    const oct = (doc.content as Json[]).find((n) => n.table)!;
    const rows = oct.table.body.slice(2).map((r: Json[]) => r.map(text));
    expect(rows).toHaveLength(5);
    expect(rows[4]).toEqual(['Okt. 2026', 'PayPal-Gebühren · aus 2 Zahlungen', 'Folgt den Zahlungen', '', '', '−4,69 €']);
    expect(oct.table.body[0][0].columns[1].text).toBe('Einnahmen 170,00 €    Ausgaben gesamt −34,69 €    Ergebnis 135,31 €');
    expect(doc.content[1].text).toContain('außer Privat. Die Gebühren, die von diesen Zahlungen einbehalten wurden, zählen zu den Ausgaben.');
    expect(JSON.stringify(doc.content)).not.toContain('PayPal fees');
  });
});

test.describe('#14378 §3.90 captures', () => {
  test.skip(!process.env.EVIDENCE_DIR, 'evidence only');
  test.skip(({ isMobile }) => isMobile, 'the widths are set here');

  // #14379: the Book entries PDF of case D, as the button saves it.
  test('the Book entries PDF of case D', async ({ page }) => {
    await page.clock.setFixedTime(OCTOBER);
    await openBook(page, caseFake(byCase('D')));
    await expect(month(page, '2026-10')).toBeVisible();
    const done = page.waitForEvent('download');
    await page.locator('[data-test="book-pdf"]').click();
    await (await done).saveAs(`${process.env.EVIDENCE_DIR}/book-entries-case-d.pdf`);
  });

  for (const width of [1440, 768, 390]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`the Book with case D at ${width}, ${theme}`, async ({ page }) => {
        const dir = process.env.EVIDENCE_DIR!;
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        await openBook(page, caseFake(byCase('D')), width);
        await expect(month(page, '2026-10')).toBeVisible();
        await openAllMonths(page);
        await page.waitForTimeout(400);
        await page.locator('[data-test="book-panel"]').screenshot({ path: `${dir}/book-case-d-${width}-${theme}.png` });
      });
    }
  }
});
