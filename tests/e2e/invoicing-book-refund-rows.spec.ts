import { test, expect, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { bookFollowingRows } from '../../src/components/invoicing/ledgerRows.js';
import { bookPdfFromState } from '../../src/components/invoicing/bookPdf.js';

/** Invoices app, system_3 #12350-B3 (#13055): the Book counts the refund and
 *  reversal rows stored from PayPal files (ruling 8). Each row is a row in
 *  its own month with the amount it counts. The month heads, the period
 *  lines, the chart and the PDF count it, and the PDF's entry count includes
 *  it. Every call is answered by an in-memory fake; a catch-all /api/ → 404
 *  is registered FIRST so nothing reaches the live server.
 *
 *  The epic's figures: payment P €120.00 on 2026-10-03, row R a Refund paid
 *  of €30.00 on 2026-11-12. The names and ids are invented. With
 *  EVIDENCE_DIR set, the §3.90 captures are saved there. */

type Json = Record<string, any>;

// The spec's case table, shared with aspirant-server and B1's count spec.
const cases: { cases: Json[] } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'paypal_rows_cases.json'), 'utf8'));

interface Fake {
  payments: Json[];
  rows: Json[];
  categories: Json[];
  /** The status /paypal-rows answers with, 200 unless set. */
  rowsStatus?: number;
}

const P_ID = 7;
const P_TXN = '1AB23456CD789012E';
const R_TXN = '4XY12345AB678901C';
// After every case's last row (case Q's is in January 2027), so every
// month the table names is one the Book shows.
const AFTER_EVERY_CASE = new Date('2027-02-15T12:00:00Z');
// Case A's own day: both its months are in Q4 2026.
const CASE_A_DAY = new Date('2026-12-13T12:00:00Z');

const paymentP = (over: Json = {}) => ({
  id: P_ID, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: P_TXN, shown_reference: P_TXN,
  paid_on: '2026-10-03T00:00:00Z', created_at: '2026-10-04T09:00:00Z', currency: 'EUR', gross_cents: 12000,
  sender_name: 'Mara Esempio', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: null,
  invoice: null, on_issued_invoice: false, ...over,
});

let rowSeq = 0;
const row = (txn: string, kind: string, day: string, cents: number, over: Json = {}) => ({
  id: ++rowSeq, transaction_id: txn, reference_txn_id: P_TXN, kind,
  paid_on: `${day}T00:00:00Z`, created_at: `${day}T10:00:00Z`, currency: 'EUR', amount_cents: cents, fee_cents: 0,
  payment_id: P_ID, ...over,
});

const refundR = () => row(R_TXN, 'refund_paid', '2026-11-12', 3000);
const STARTERS = ['materials and supplies', 'travel', 'other'].map((name, i) => ({ id: i + 1, name, counts_as: 'other', builtin: true, removed_at: null }));

function newFake(over: Partial<Fake> = {}): Fake {
  return { payments: [paymentP()], rows: [refundR()], categories: STARTERS, ...over };
}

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
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: fake.payments });
    if (path === '/invoicing/paypal-rows' && method === 'GET') {
      if (fake.rowsStatus && fake.rowsStatus !== 200) return json(route, fake.rowsStatus, { error: { code: 'internal', message: 'down' } });
      return json(route, 200, { rows: fake.rows });
    }
    if (path === '/invoicing/book/selection') {
      return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    }
    if (path === '/invoicing/expense-categories' && method === 'GET') return json(route, 200, { categories: fake.categories });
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

const eur = (cents: number) => `€${(cents / 100).toFixed(2)}`;
const bookRow = (page: Page, key: string) => page.locator(`[data-test="book-row"][data-row-key="${key}"]`);
const month = (page: Page, key: string) => page.locator(`[data-test="book-month"][data-group="${key}"]`);

// Every month head the Book shows, as { 'YYYY-MM': { in, out } } in cents.
async function monthHeads(page: Page): Promise<Record<string, { in_cents: number; out_cents: number }>> {
  return page.locator('[data-test="book-month"]').evaluateAll((els) => {
    const cents = (t: string | null | undefined) => Math.round(Number(String(t || '').replace(/[^0-9.]/g, '')) * 100);
    const out: Record<string, { in_cents: number; out_cents: number }> = {};
    for (const el of els) {
      const head = el.querySelector('[data-test="month-head"]');
      out[el.getAttribute('data-group') || ''] = {
        in_cents: cents(head?.querySelector('[data-test="total-in"]')?.textContent),
        out_cents: cents(head?.querySelector('[data-test="total-out"]')?.textContent),
      };
    }
    return out;
  });
}

// Opens every month fold that is closed.
async function openAllMonths(page: Page): Promise<void> {
  const months = page.locator('[data-test="book-month"]');
  for (let i = 0; i < (await months.count()); i += 1) {
    const m = months.nth(i);
    if (!(await m.evaluate((el) => (el as HTMLDetailsElement).open))) await m.locator('[data-test="month-head"]').click();
  }
}

test.describe('#13055 every case in the shared table, through the page', () => {
  test.skip(({ isMobile }) => isMobile, 'one width is enough for the sums');

  for (const c of cases.cases) {
    test(`case ${c.case}: the month heads are the table's months`, async ({ page }) => {
      await page.clock.setFixedTime(AFTER_EVERY_CASE);
      const fake = newFake({
        payments: [paymentP({ paid_on: `${c.payment.paid_on}T00:00:00Z`, gross_cents: c.payment.amount_cents, category: c.payment_counts ? 'paid_work' : 'uncategorised' })],
        rows: c.rows.map((r: Json) => row(r.transaction_id, r.kind, r.paid_on, r.amount_cents)),
      });
      await openBook(page, fake);
      const expected = Object.fromEntries(
        Object.entries(c.months as Record<string, { in_cents: number; out_cents: number }>).filter(([, m]) => m.in_cents || m.out_cents),
      );
      if (!Object.keys(expected).length) {
        await expect(page.locator('[data-test="book-empty"]')).toBeVisible();
        return;
      }
      await expect(page.locator('[data-test="book-month"]').first()).toBeVisible();
      const heads = await monthHeads(page);
      const shown = Object.fromEntries(Object.entries(heads).filter(([, m]) => m.in_cents || m.out_cents));
      expect(shown).toEqual(expected);
    });
  }
});

test.describe('#13055 ruling 8: the row, the heads and the door', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  test('case A at 1440: R in November at €30.00, Follows its payment, no Receipt', async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake());
    await openAllMonths(page);
    const r = bookRow(page, `r${R_TXN}`);
    await expect(r).toHaveCount(1);
    await expect(r).toHaveAttribute('data-type', 'out');
    expect(await month(page, '2026-11').locator(`[data-row-key="r${R_TXN}"]`).count()).toBe(1);
    await expect(r.locator('[data-test="book-row-description"]')).toHaveText('Mara Esempio · Refund paid, payment of 3 Oct 2026');
    await expect(r).toContainText('Follows its payment');
    await expect(r).toContainText(/[-−]€30\.00/);
    await expect(r.locator('[data-test="book-row-invoice"]')).toHaveCount(0);
    await expect(r.locator('[data-test="book-expense-receipt"]')).toHaveCount(0);
    await expect(r.locator('[data-test="book-row-not-counted"]')).toHaveCount(0);

    // The month heads and the period lines.
    await expect(month(page, '2026-10').locator('[data-test="month-head"]')).toContainText(/In €120\.00\s*Out €0\.00\s*Result €120\.00/);
    await expect(month(page, '2026-11').locator('[data-test="month-head"]')).toContainText(/In €0\.00\s*Out €30\.00\s*Result [-−]€30\.00/);
    await expect(page.locator('[data-test="book-period-quarter"]')).toHaveText(/This quarter, Q4 2026\s*In €120\.00\s*Out €30\.00\s*Result €90\.00/);
    await expect(page.locator('[data-test="book-period-year"]')).toHaveText(/Year to date, 2026\s*In €120\.00\s*Out €30\.00\s*Result €90\.00/);

    // Its door opens its payment's dialog.
    await r.locator('[data-test="book-row-edit"]').click();
    await expect(page.locator('[data-test="edit-facts"]')).toBeVisible();
    await expect(page.locator('[data-test="edit-facts"]')).toContainText(R_TXN);
  });

  test("the payment's own Edit on the Book lists its rows too", async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake());
    await openAllMonths(page);
    await bookRow(page, `p${P_ID}`).locator('[data-test="book-row-edit"]').click();
    await expect(page.locator('[data-test="edit-facts"]')).toContainText(R_TXN);
    await expect(page.locator('[data-test="edit-facts"]')).toContainText('€90.00 of €120.00');
  });

  test('case A at 390: the card, its name, and its tap', async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake(), 390);
    await openAllMonths(page);
    const card = bookRow(page, `r${R_TXN}`);
    await expect(card.locator('[data-test="book-card-who"]')).toHaveText('Mara Esempio');
    await expect(card).toContainText(/[-−]€30\.00/);
    await expect(card.locator('[data-test="book-card-date-line"]')).toHaveText('12 Nov 2026 · PayPal');
    await expect(card.locator('[data-test="book-card-what"]')).toHaveText('Refund paid, payment of 3 Oct 2026');
    await expect(card.locator('[data-test="book-card-category"]')).toHaveText('Follows its payment');
    await expect(card.locator('[data-test="card-door"]')).toHaveText('Edit');
    await expect(card.locator('[data-test="book-expense-receipt"]')).toHaveCount(0);
    await expect(card.locator('[data-test="card-body"]')).toHaveAttribute('aria-label', 'Edit the payment this refund follows: 3 Oct 2026 · Mara Esempio');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await card.locator('[data-test="card-body"]').click();
    await expect(page.locator('[data-test="edit-facts"]')).toBeVisible();
  });

  test('case B: the payment is Uncategorised, so neither it nor R is in the Book', async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake({ payments: [paymentP({ category: 'uncategorised' })] }));
    await expect(page.locator('[data-test="book-empty"]')).toBeVisible();
    await expect(page.locator('[data-test="book-row"]')).toHaveCount(0);
  });

  test('case H: the reversal is in Out in November, its return in In in December, with no sign', async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake({ rows: [row('V1', 'reversal', '2026-11-20', 12000), row('W1', 'reversal_returned', '2026-12-05', 12000, { reference_txn_id: 'V1' })] }));
    await openAllMonths(page);
    await expect(month(page, '2026-11').locator('[data-test="month-head"]')).toContainText(/In €0\.00\s*Out €120\.00/);
    await expect(month(page, '2026-12').locator('[data-test="month-head"]')).toContainText(/In €120\.00\s*Out €0\.00/);
    const back = bookRow(page, 'rW1');
    await expect(back).toHaveAttribute('data-type', 'in');
    await expect(back.locator('[data-test="book-row-description"]')).toHaveText('Mara Esempio · Reversal returned, payment of 3 Oct 2026');
    await expect(back).toContainText('€120.00');
    await expect(back).not.toContainText(/[-−]€120\.00/);
    await expect(page.locator('[data-test="book-period-quarter"]')).toHaveText(/In €240\.00\s*Out €120\.00\s*Result €120\.00/);
  });

  test("case P: the refund counts for nothing, so it is not listed", async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake({ rows: [row('V1', 'reversal', '2026-11-20', 12000), row('R2', 'refund_paid', '2026-12-01', 3000)] }));
    await openAllMonths(page);
    await expect(bookRow(page, 'rV1')).toHaveCount(1);
    await expect(bookRow(page, 'rR2')).toHaveCount(0);
    await expect(page.locator('[data-test="book-month"][data-group="2026-12"]')).toHaveCount(0);
  });

  test('case A: the chart counts R in November, as the month heads do', async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake());
    const chart = page.locator('[data-test="book-chart"]');
    await expect(chart).toHaveAttribute('data-labels', 'Oct 2026,Nov 2026,Dec 2026');
    await expect(chart).toHaveAttribute('data-income', '120,0,0');
    await expect(chart).toHaveAttribute('data-expenses', '0,30,0');
  });

  test('a row of a payment not in euros is listed as its payment is, and not counted', async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake({ payments: [paymentP({ currency: 'USD' })], rows: [row(R_TXN, 'refund_paid', '2026-11-12', 3000, { currency: 'USD' })] }));
    await openAllMonths(page);
    const r = bookRow(page, `r${R_TXN}`);
    await expect(r.locator('[data-test="book-row-not-counted"]')).toHaveText('Not counted: not in euros');
    await expect(page.locator('[data-test="book-not-counted"]')).toHaveText('2 entries in other currencies (USD) are not counted.');
    await expect(month(page, '2026-11').locator('[data-test="month-head"]')).toContainText(/In €0\.00\s*Out €0\.00/);
  });

  test('"Change what counts" says the rule once, under the money-in ticks', async ({ page }) => {
    await openBook(page, newFake());
    await page.locator('[data-test="book-change-summary"]').click();
    const note = page.locator('[data-test="book-ticks-in"] [data-test="book-ticks-in-note"]');
    await expect(note).toHaveText('A refund or reversal counts when its payment does.');
    await expect(page.locator('[data-test="book-counting-line"]')).not.toContainText('refund');
  });

  test("the PDF's entry count includes R", async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake());
    await expect(page.locator('[data-test="book-pdf-caption"]')).toContainText('2 entries');
  });

  test('rows that did not arrive: the Book says so, and shows no totals', async ({ page }) => {
    await page.clock.setFixedTime(CASE_A_DAY);
    await openBook(page, newFake({ rowsStatus: 500 }));
    await expect(page.locator('[data-test="book-rows-unread"]')).toContainText('The Book could not be loaded: your refunds and reversals did not arrive.');
    await expect(page.locator('[data-test="book-rows-retry"]')).toHaveText('Try again');
    await expect(page.locator('[data-test="book-month"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-row"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-period"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-chart"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-export"]')).toHaveCount(0);
    await expect(page.locator('[data-test="book-expenses-unread"]')).toHaveCount(0);
  });
});

// The file is made from the tab's raw state (bookPdf.js); these run in Node.
test.describe("#13055 the PDF's German words for a row", () => {
  const selection = { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] };
  const presets = [{ id: 'work_only', name: 'Work only', builtin: true }];
  const p = paymentP();
  const kinds: Array<[string, string]> = [
    ['refund_paid', 'Erstattung gezahlt'],
    ['reversal', 'Rückbuchung'],
    ['reversal_returned', 'Rückbuchung zurückerhalten'],
  ];

  const docText = (categories: Json[], rows: Json[]) => {
    const months = [{ key: '2026-11', label: 'November 2026', rows, inCents: 0, outCents: 3000, resultCents: -3000 }];
    const { doc } = bookPdfFromState({ selection, presets, categories, months, madeOn: '2026-12-13', now: CASE_A_DAY });
    return JSON.stringify(doc);
  };

  for (const [kind, word] of kinds) {
    test(`${kind}: "${word}, Zahlung vom 03.10.2026", and "Folgt der Zahlung"`, () => {
      // A return follows only a reversal; each counts by ruling 3.
      const rows = kind === 'reversal_returned'
        ? [row('V9', 'reversal', '2026-11-01', 12000), row('W9', kind, '2026-11-12', 3000)]
        : [row('X9', kind, '2026-11-12', 3000)];
      const listed = bookFollowingRows([p], rows, () => true).filter((r: Json) => r.refund.kind === kind);
      expect(listed).toHaveLength(1);
      const text = docText(STARTERS, listed);
      expect(text).toContain(`Mara Esempio · ${word}, Zahlung vom 03.10.2026`);
      expect(text).toContain('Folgt der Zahlung');
      expect(text).not.toContain('Follows its payment');
      expect(text).not.toContain('payment of');
    });
  }

  test('a category of zirs named "Folgt der Zahlung" gives the row\'s cell "(vorgegeben)"', () => {
    const listed = bookFollowingRows([p], [refundR()], () => true);
    const text = docText([...STARTERS, { id: 9, name: 'Folgt der Zahlung', builtin: false, removed_at: null }], listed);
    expect(text).toContain('Folgt der Zahlung (vorgegeben)');
  });
});

// The §3.90 captures, with EVIDENCE_DIR set: the Book with case A, both
// months open, at 390 and 1440, light and dark. The same test run on the
// branch's base gives the "before" set: it captures before it asserts
// anything this change adds.
test.describe('#13055 captures', () => {
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
  test.skip(!process.env.EVIDENCE_DIR, 'captures only with EVIDENCE_DIR');

  for (const width of [1440, 390]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`the Book with case A at ${width}, ${theme}`, async ({ page }) => {
        const dir = process.env.EVIDENCE_DIR!;
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        await openBook(page, newFake(), width);
        await expect(page.locator('[data-test="book-month"]').first()).toBeVisible();
        await openAllMonths(page);
        await page.locator('[data-test="book-change-summary"]').click();
        await page.waitForTimeout(400);
        await page.locator('[data-test="book-panel"]').screenshot({ path: `${dir}/book-case-a-${width}-${theme}.png` });
      });
    }
  }
});
