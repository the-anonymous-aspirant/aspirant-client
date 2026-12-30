import { test, expect, type Page, type Route, type Locator } from '@playwright/test';
import {
  seedTrustedSessionAs,
  seedAdminSession,
  dismissMobileSidebarIfPresent,
} from './helpers/mockBackend';
import { seenLines, seenLineSteps } from './helpers/seenLines';

/** Transactions at desktop (system_3 #12275, from the #11498 review's D2-1,
 *  D2-2 and D2-3): a row reads the Book's "{who} · {what}" with at most one
 *  muted line under it, the payer's name once, and no Category label cut.
 *  Every call is answered by an in-memory fake; a catch-all /api/ → 404 is
 *  registered FIRST so nothing reaches the live server. Invented records
 *  only. */

type Json = Record<string, any>;

// The server's starter expense categories (aspirant-server
// data_models/invoicing_expenses.go DefaultExpenseCategories), one custom
// name of 20 characters, and one of 100, the server's limit (review point 2).
const STARTER = [
  'materials and supplies',
  'studio rent and energy',
  'insurance and fees',
  'advertising',
  'travel',
  'office and postage',
  'phone and internet',
  'advice',
  'training',
  'other',
];
const CUSTOM_20 = 'Werkzeuge und Zubehör';
const CUSTOM_100 =
  'Rahmen, Passepartouts und Glas für die Ausstellung im Kunstverein am Hafen, mit Lieferung und Montage';

const CLIENTS = [
  { id: 1, name: 'Mara Esempio', address: 'Beispielweg 1' },
  { id: 2, name: 'Lena Maier', address: 'Musterstraße 2' },
];

const pay = (over: Json): Json => ({
  kind: 'incoming',
  currency: 'EUR',
  fee_cents: 0,
  net_cents: 0,
  sender_email: '',
  reference: '',
  method: '',
  source: 'manual',
  entry: 'manual',
  category: 'paid_work',
  client_id: null,
  on_invoice: false,
  on_issued_invoice: false,
  invoice: null,
  removed_at: null,
  created_at: '2026-11-10T10:00:00Z',
  ...over,
});

const spend = (over: Json): Json => ({
  currency: 'EUR',
  client_id: null,
  reference: '',
  payee: '',
  removed_at: null,
  source: 'n26',
  entry: 'import',
  created_at: '2026-11-10T10:00:00Z',
  amount_cents: 1234,
  ...over,
});

const PAYMENTS = [
  // A hand entry whose payer is its client: the walk's four-line row.
  pay({
    id: 1,
    transaction_id: 'M-same',
    paid_on: '2026-11-20T00:00:00Z',
    method: 'paypal',
    reference: 'PPHAND00000000001',
    sender_name: 'Mara Esempio',
    note: 'Anzahlung Porträt',
    client_id: 1,
    gross_cents: 30000,
  }),
  // The same by §3.142 Decision 4: case, a dot and a space apart.
  pay({
    id: 2,
    transaction_id: 'M-norm',
    paid_on: '2026-11-19T00:00:00Z',
    method: 'cash',
    sender_name: 'mara  esempio.',
    note: 'Skizze',
    client_id: 1,
    gross_cents: 5000,
  }),
  // Someone else paid for the client's work.
  pay({
    id: 3,
    transaction_id: 'M-other',
    paid_on: '2026-11-18T00:00:00Z',
    method: 'cash',
    sender_name: 'Jonas Beispiel',
    note: 'Geschenkgutschein',
    client_id: 2,
    gross_cents: 8000,
  }),
  // An import with a payer e-mail and no client.
  pay({
    id: 4,
    transaction_id: 'PP-none',
    source: 'paypal',
    entry: 'import',
    paid_on: '2026-11-17T00:00:00Z',
    sender_name: 'Kiosk Esempio',
    sender_email: 'kiosk@example.test',
    note: 'Postkarten',
    category: 'uncategorised',
    gross_cents: 2000,
  }),
  // An import whose payer is its client: nothing under the line.
  pay({
    id: 5,
    transaction_id: 'PP-same',
    source: 'paypal',
    entry: 'import',
    paid_on: '2026-11-16T00:00:00Z',
    sender_name: 'Lena Maier',
    sender_email: 'lena@example.test',
    note: 'Porträt',
    client_id: 2,
    gross_cents: 45000,
  }),
];

const EXPENSES = [...STARTER, CUSTOM_20, CUSTOM_100].map((category, i) =>
  spend({
    id: 100 + i,
    transaction_id: `N26-E${i}`,
    paid_on: `2026-11-${String(15 - Math.min(i, 13)).padStart(2, '0')}T00:00:00Z`,
    // An import keeps its payee in reference (ledgerRows: describeRow).
    payee: `Laden ${i + 1}`,
    reference: `Laden ${i + 1}`,
    note: 'Kartenzahlung',
    category,
  })
);

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page, width = 1440, extra: Json[] = []): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.route(/\/api\//, (route) =>
    json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } })
  );
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    if (path === '/invoicing/profile')
      return json(route, 200, {
        saved: true,
        profile: {
          full_name: 'Flower Example',
          address: 'A',
          steuernummer: '12/345/67890',
          is_kleinunternehmer: true,
          invoice_number_prefix: '2026',
          next_invoice_number: 1,
        },
      });
    if (path === '/invoicing/clients') return json(route, 200, { clients: CLIENTS });
    if (path === '/invoicing/payments' && method === 'GET')
      return json(route, 200, { payments: [...PAYMENTS, ...extra] });
    if (path === '/invoicing/invoices' && method === 'GET')
      return json(route, 200, { invoices: [] });
    if (path === '/invoicing/expenses' && method === 'GET')
      return json(route, 200, { expenses: EXPENSES });
    if (path === '/invoicing/expense-categories' && method === 'GET')
      return json(route, 200, {
        categories: [...STARTER, CUSTOM_20, CUSTOM_100].map((name, i) => ({
          id: i + 1,
          name,
          counts_as: name,
          builtin: STARTER.includes(name),
          created_at: '2026-01-01T00:00:00Z',
        })),
      });
    if (path === '/invoicing/book/selection' && method === 'GET')
      return json(route, 200, {
        selection: {
          preset: 'work_only',
          changed: false,
          income: ['paid_work'],
          expense_all: true,
          expense: [],
        },
        presets: [{ id: 'work_only', name: 'Work only', builtin: true }],
      });
    return json(route, 404, {
      error: { code: 'not_found', message: `unmocked ${method} ${path}` },
    });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  await expect(row(page, 'M-same')).toBeVisible();
}

const row = (page: Page, txn: string) =>
  page.locator(
    `[data-test="payment-row"][data-txn="${txn}"], [data-test="expense-row"][data-txn="${txn}"]`
  );

// The text lines an element's text takes. A box starts a new line only when
// it sits below the current line's first box; a box beside the line (the
// select's caret, centred against a two-line label) is not a line of its own.
const linesOf = (loc: Locator) =>
  loc.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const boxes = [...range.getClientRects()]
      .filter((r) => r.width > 0 && r.height > 0)
      .sort((a, b) => a.top - b.top);
    let lines = 0;
    let bottom = -Infinity;
    for (const r of boxes) {
      if (r.top >= bottom - 2) {
        lines += 1;
        bottom = r.bottom;
      }
    }
    return lines;
  });

test.describe('#12275 Transactions at desktop: a row in two lines, every category whole', () => {
  test.skip(({ isMobile }) => isMobile, 'the phone card is not changed by this task (ruling 4)');

  test('a hand-entered payment whose payer is its client is two lines, with the name once', async ({
    page,
  }) => {
    await open(page);
    const r = row(page, 'M-same');
    const who = r.locator('td:has([data-test="row-who"])');
    await expect(r.locator('[data-test="row-who-what"]')).toHaveText(
      'Mara Esempio · Anzahlung Porträt'
    );
    await expect(r.locator('[data-test="row-detail"]')).toHaveText('PayPal · PPHAND00000000001');
    await expect(r.locator('[data-test="row-client"]')).toHaveCount(0);
    expect((await who.innerText()).split('Mara Esempio').length - 1, 'the name prints once').toBe(
      1
    );
    expect(await linesOf(r.locator('[data-test="row-who-what"]')), 'who and what on one line').toBe(
      1
    );
    expect(await linesOf(r.locator('[data-test="row-detail"]')), 'one muted line').toBe(1);
    // No cell of the row takes more than two text lines.
    for (const cell of await r.locator('td').all())
      expect(await linesOf(cell), 'a cell of the row').toBeLessThanOrEqual(2);
    // The muted line is in the muted ink.
    const [ink, muted] = await r.locator('[data-test="row-detail"]').evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--text-muted)';
      // Beside the line, not in it: the muted ink is a share of the ink
      // around it, so a probe inside would take that share twice.
      el.parentElement!.appendChild(probe);
      const out = [getComputedStyle(el).color, getComputedStyle(probe).color];
      probe.remove();
      return out;
    });
    expect(ink).toBe(muted);
  });

  test('"the same" is §3.142 Decision 4: case, dots and spaces do not make a second name', async ({
    page,
  }) => {
    await open(page);
    const r = row(page, 'M-norm');
    await expect(r.locator('[data-test="row-detail"]')).toHaveText('Bar (Cash)');
    await expect(r.locator('[data-test="row-client"]')).toHaveCount(0);
  });

  test('a client other than the payer, or none, is said on the muted line', async ({ page }) => {
    await open(page);
    await expect(row(page, 'M-other').locator('[data-test="row-detail"]')).toHaveText(
      'Bar (Cash) · Client: Lena Maier'
    );
    await expect(row(page, 'M-other').locator('[data-test="row-client"]')).toHaveText(
      'Client: Lena Maier'
    );
    await expect(row(page, 'PP-none').locator('[data-test="row-detail"]')).toHaveText('No client');
  });

  test("an import's payer e-mail leaves the row, and a payer who is the client adds no line", async ({
    page,
  }) => {
    await open(page);
    for (const txn of ['PP-none', 'PP-same']) {
      const text = await row(page, txn).locator('td:has([data-test="row-who"])').innerText();
      expect(text, `${txn}: no e-mail`).not.toContain('@example.test');
    }
    await expect(row(page, 'PP-same').locator('[data-test="row-who-what"]')).toHaveText(
      'Lena Maier · Porträt'
    );
    await expect(row(page, 'PP-same').locator('[data-test="row-detail"]')).toHaveCount(0);
  });

  test('an expense prints no client', async ({ page }) => {
    await open(page);
    const r = row(page, 'N26-E0');
    await expect(r.locator('[data-test="row-who-what"]')).toHaveText('Laden 1 · Kartenzahlung');
    await expect(r.locator('[data-test="row-client"], [data-test="row-detail"]')).toHaveCount(0);
  });

  // Ruling 3 as design_agent ruled it (c80662, option B): the column is
  // 12.75rem, the most the table allows at 1280 with the sidebar open. It
  // holds 18 characters of Iosevka on a line, so the 18-character starter
  // names are on one line and the two 22-character ones and the 21-character
  // custom one wrap to two, never cut. At 1024 the table is cards (§3.165),
  // whose trigger holds every one of them on a line.
  for (const width of [1440, 1024]) {
    test(`no Category label is cut at ${width}: a name of up to 18 characters on one line, a longer one wraps, 100 characters wrap`, async ({
      page,
    }) => {
      await open(page, width);
      const cut = async (txn: string) =>
        row(page, txn)
          .locator('.select__value')
          .evaluate((el) => {
            const trigger = el.closest('.select__trigger') as HTMLElement;
            return {
              text: el.textContent!.trim(),
              wide: el.scrollWidth > el.clientWidth + 1,
              tall: trigger.scrollHeight > trigger.clientHeight + 1,
              ellipsis:
                getComputedStyle(el).textOverflow === 'ellipsis' &&
                getComputedStyle(el).whiteSpace === 'nowrap',
            };
          });
      for (const [i, name] of [...STARTER, CUSTOM_20].entries()) {
        const txn = `N26-E${i}`;
        const c = await cut(txn);
        // A starter shows with its capital (#12288); the stored name is
        // what is sent. The length is the stored name's.
        expect(c.text, txn).toBe(STARTER.includes(name) ? name.charAt(0).toUpperCase() + name.slice(1) : name);
        expect(c.wide || c.tall || c.ellipsis, `"${name}" is cut`).toBe(false);
        expect(
          await linesOf(row(page, txn).locator('.select__value')),
          `"${name}" (${name.length} characters) at ${width}`
        ).toBe(width === 1440 && name.length > 18 ? 2 : 1);
        if (width === 1440)
          for (const cell of await row(page, txn).locator('td').all())
            expect(
              await linesOf(cell),
              `a cell of the "${name}" row: ${(await cell.innerText()).replace(/\s+/g, ' ')}`
            ).toBeLessThanOrEqual(2);
      }
      const long = `N26-E${STARTER.length + 1}`;
      const c = await cut(long);
      expect(c.text).toBe(CUSTOM_100);
      expect(c.wide || c.tall, 'the 100-character name is cut').toBe(false);
      expect(
        await linesOf(row(page, long).locator('.select__value')),
        'the 100-character name wraps'
      ).toBeGreaterThan(1);
      // A payment's longest income category, too.
      const u = await row(page, 'PP-none')
        .locator('.select__value')
        .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(u, '"Uncategorised" is cut').toBe(false);
    });
  }

  // B leaves no spare pixel here (c80662): 40 + 120 + 168 + 204 + 164 + 128 +
  // 192 = 1016px, the table's box at 1280 with the sidebar open. A wider
  // column turns the default desktop viewport into cards.
  test('at 1280×720 with the sidebar open, Transactions is still the table', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open(page, 1280);
    await page.setViewportSize({ width: 1280, height: 720 });
    const margin = await page
      .locator('.app-main')
      .evaluate((el) => parseFloat(getComputedStyle(el).marginLeft));
    expect(margin, 'the sidebar is open').toBeGreaterThan(150);
    const panel = page.locator('[data-test="payments-panel"]');
    await expect(panel.locator('table thead th').first()).toBeVisible();
    await expect(row(page, 'M-same').locator('td').first()).toBeVisible();
    const scroll = panel.locator('.data-table__scroll').first();
    const [sw, cw] = await scroll.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(sw, 'no sideways scroll').toBeLessThanOrEqual(cw + 1);
    const category = (await panel.locator('table thead th', { hasText: 'Category' }).boundingBox())!;
    expect(Math.round(category.width)).toBe(204);
  });

  test('the Invoice button stays whole, the last column stays 12rem, and nothing scrolls sideways', async ({
    page,
  }) => {
    await open(page);
    const generate = row(page, 'M-same').locator('[data-test="row-generate"]');
    await expect(generate).toBeVisible();
    expect(await linesOf(generate), '"Generate invoice" on one line').toBe(1);
    expect(
      await generate.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      '"Generate invoice" is cut'
    ).toBe(true);
    const generateBox = (await generate.boundingBox())!;
    const cellBox = (await row(page, 'M-same')
      .locator('td:has([data-test="row-generate"])')
      .boundingBox())!;
    expect(generateBox.x + generateBox.width, 'the button inside its cell').toBeLessThanOrEqual(
      cellBox.x + cellBox.width + 1
    );
    const last = (await row(page, 'M-same').locator('td').last().boundingBox())!;
    expect(Math.round(last.width)).toBe(192);
    const scroll = page.locator('[data-test="payments-panel"] .data-table__scroll').first();
    const [sw, cw] = await scroll.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(sw, 'no sideways scroll').toBeLessThanOrEqual(cw + 1);
  });
});

// system_3 #14324 (UX walk AM.4): the muted line is dot-joined, as the
// phone's lines are (§3.167 Decision 2 as amended), so where it wraps no line
// of it starts or ends with "·". The reviewer's row: a bank transfer by hand
// with a reference, whose payer is its client.
test.describe('#14324 the muted line never starts a line with a dot', () => {
  test.skip(({ isMobile }) => isMobile, 'the phone card leaves the method to Edit payment (#12287 ruling 6)');

  const WALK = [
    pay({
      id: 7,
      transaction_id: 'M-walk',
      paid_on: '2026-11-21T00:00:00Z',
      method: 'bank_transfer',
      reference: 'E2E-007',
      sender_name: 'Mara Esempio',
      note: 'Tattoo (small)',
      client_id: 1,
      gross_cents: 6000,
    }),
    // The same, paid by someone else: method, reference and client.
    pay({
      id: 8,
      transaction_id: 'M-walk-other',
      paid_on: '2026-11-21T00:00:00Z',
      method: 'bank_transfer',
      reference: 'E2E-008',
      sender_name: 'Jonas Beispiel',
      note: 'Tattoo',
      client_id: 2,
      gross_cents: 22000,
    }),
  ];


  for (const width of [1440, 1280]) {
    test(`at ${width}: the reviewer's row and its three-fact sibling read whole, and no line of either starts or ends with "·"`, async ({ page }) => {
      await open(page, width, WALK);
      const walk = row(page, 'M-walk').locator('[data-test="row-detail"]');
      const other = row(page, 'M-walk-other').locator('[data-test="row-detail"]');
      // The text is what it was: the facts, joined by their dots.
      await expect(walk).toHaveText('Banküberweisung (Bank transfer) · E2E-007');
      await expect(row(page, 'M-walk').locator('[data-test="payment-manual"]')).toHaveText('Banküberweisung (Bank transfer) · E2E-007');
      await expect(other).toHaveText('Banküberweisung (Bank transfer) · E2E-008 · Client: Lena Maier');
      await expect(row(page, 'M-walk-other').locator('[data-test="row-client"]')).toHaveText('Client: Lena Maier');
      for (const [name, line] of [['M-walk', walk], ['M-walk-other', other]] as const) {
        const lines = await seenLines(line);
        expect(lines.length, `${name} has a muted line`).toBeGreaterThan(0);
        for (const l of lines) {
          expect(l.startsWith('·'), `${name}: a line starts with a dot: ${JSON.stringify(lines)}`).toBe(false);
          expect(l.endsWith('·'), `${name}: a line ends with a dot: ${JSON.stringify(lines)}`).toBe(false);
        }
      }
    });
  }

  test.describe('§3.90 captures', () => {
    test.skip(!process.env.EVIDENCE_DIR, 'evidence only');
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark'] as const) {
        test(`the reviewer's row at ${width}, ${theme}`, async ({ page }) => {
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme });
          await open(page, width, WALK);
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${process.env.EVIDENCE_DIR}/transactions-${width}-${theme}.png`, animations: 'disabled' });
        });
      }
    }
  });
});

// system_3 #14406 (from #14324's c91634): the "{who} · {what}" line was one
// run of text, so at 1440 "Jonas Beispiel · Geschenkgutschein" broke as
// "Jonas Beispiel ·" / "Geschenkgutschein". Both cells are now dot-joins.
test.describe('#14406 the who-and-what line never starts or ends a line with a dot', () => {
  const bad = (lines: string[]) => lines.filter((l) => l.startsWith('·') || l.endsWith('·'));
  // The Book's description column is wider than Transactions' at 1440, so the
  // Jonas Beispiel row fits on one line there. These rows' "what" is one long
  // word at lengths a character apart, so on the old markup one of them
  // breaks just after the dot whatever the column's exact width.
  const LONG = Array.from({ length: 13 }, (_, i) =>
    pay({
      id: 900 + i,
      transaction_id: `M-long-${i}`,
      paid_on: '2026-11-05T00:00:00Z',
      method: 'cash',
      sender_name: 'Jonas Beispiel-Nachbarhaus',
      note: `Geschenkgutschein${'verlängerung'.slice(0, i)}`,
      gross_cents: 1000 + i,
    })
  );

  // Since system_3 #15200 "Who and what for" is 328px at 1440 and the Jonas
  // Beispiel row fits on one line there too, so Transactions also takes the
  // LONG rows, some of which wrap at any width.
  test('Transactions at 1440: the wrapping rows and every other row', async ({ page }) => {
    await open(page, 1440, LONG);
    const cell = row(page, 'M-other').locator('[data-test="row-who-what"]');
    await expect(cell).toHaveText('Jonas Beispiel · Geschenkgutschein');
    await expect(row(page, 'M-other').locator('[data-test="row-who"]')).toHaveText('Jonas Beispiel');
    await expect(row(page, 'M-other').locator('[data-test="row-what"]')).toHaveText('Geschenkgutschein');
    const all = await Promise.all((await page.locator('[data-test="row-who-what"]').all()).map((c) => seenLines(c)));
    expect(all.filter((l) => l.length > 1).length, `some rows wrap at 1440: ${JSON.stringify(all)}`).toBeGreaterThan(0);
    expect(all.flatMap(bad), JSON.stringify(all.filter((l) => l.length > 1))).toEqual([]);
  });

  test('the Book at 1440: long who-and-what rows, and every other row', async ({ page }) => {
    await open(page, 1440, LONG);
    await page.getByRole('tab', { name: 'Book' }).click();
    const cells = page.locator('[data-test="book-row-description"]');
    await expect(cells.filter({ hasText: 'Jonas Beispiel · Geschenkgutschein' }).first()).toBeVisible();
    await expect(cells.filter({ hasText: /^Jonas Beispiel-Nachbarhaus · Geschenkgutscheinverlängerung$/ })).toHaveCount(1);
    const all = await Promise.all((await cells.all()).map((c) => seenLines(c)));
    expect(all.filter((l) => l.length > 1).length, `some rows wrap at 1440: ${JSON.stringify(all)}`).toBeGreaterThan(0);
    expect(all.flatMap(bad), JSON.stringify(all.filter((l) => l.length > 1))).toEqual([]);
  });

  // system_3 #14417 (#14406's dogfood, c91791): a fact wider than its cell
  // broke right after the hidden dot, so the clipped dot stood alone on a
  // line and the reader saw a blank line between who and what (1280,
  // Transactions). The LONG rows' whats are one word at thirteen lengths, so
  // some of them outgrow the cell at each width.
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1280, 1440]) {
      test(`#14417 no blank line inside a who-and-what line, ${width} ${theme}`, async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        await open(page, width, LONG);
        for (const [tab, sel] of [['Transactions', '[data-test="row-who-what"]'], ['Book', '[data-test="book-row-description"]']] as const) {
          if (tab === 'Book') await page.getByRole('tab', { name: 'Book' }).click();
          const cells = page.locator(sel).filter({ hasText: 'Nachbarhaus' });
          await expect(cells).toHaveCount(LONG.length);
          const steps = await Promise.all((await cells.all()).map((c) => seenLineSteps(c)));
          expect(steps.some((s) => s.length > 0), `${tab}: some long rows wrap at ${width}`).toBe(true);
          expect(steps.flat().filter((s) => s > 1.5), `${tab} ${width}: steps ${JSON.stringify(steps)}`).toEqual([]);
        }
      });
    }
  }

  // §3.90 captures, written only when EVIDENCE_DIR is set.
  for (const theme of ['light', 'dark'] as const) {
    for (const [tab, width] of [['Transactions', 1440], ['Book', 1440], ['Transactions', 390]] as const) {
      if (width === 390 && theme === 'dark') continue;
      test(`§3.90 ${tab}-${width}-${theme}`, async ({ page }, testInfo) => {
        test.skip(!process.env.EVIDENCE_DIR || testInfo.project.name !== 'chromium', 'evidence run only');
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        await open(page, width, tab === 'Book' ? LONG : []);
        if (tab === 'Book') await page.getByRole('tab', { name: 'Book' }).click();
        const target = tab === 'Book'
          ? page.locator('[data-test="book-row-description"]').filter({ hasText: 'Nachbarhaus' }).first()
          : row(page, 'M-other');
        await target.scrollIntoViewIfNeeded();
        await expect(target).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${process.env.EVIDENCE_DIR}/${tab.toLowerCase()}-${width}-${theme}.png`, animations: 'disabled' });
      });
    }
  }
});

/** Two lines at 1440, not three (system_3 #15200, UX walk 12-29 H, from 12-14
 *  AM.4; design ack c99534). Every column of the table but "Who and what for"
 *  is its widest state's width, each by a ruling, and the view's 1100px cap
 *  left that column 252px at 1440, so the walk's hand-entered bank transfers
 *  wrapped their muted line, "Banküberweisung (Bank transfer) · E2E-007"
 *  (about 287px), to a third line. The view's cap is now 1200px: at 1440 the
 *  view reaches the right gutter (1176px with the sidebar open, 1200px with it
 *  collapsed), and the column is 328px. Nothing changes below a viewport of
 *  about 1364px. Prose keeps the 1100px it had (limit 2). */
const WALK = [
  // The walk's rows: hand-entered bank transfers whose payer is their client,
  // so the muted line is method and reference only.
  pay({
    id: 71,
    transaction_id: 'E2E-007',
    paid_on: '2026-11-28T00:00:00Z',
    method: 'bank_transfer',
    reference: 'E2E-007',
    sender_name: 'Mara Esempio',
    note: 'Tattoo (small)',
    client_id: 1,
    amount_cents: 6000,
  }),
  pay({
    id: 72,
    transaction_id: 'E2E-006',
    paid_on: '2026-11-12T00:00:00Z',
    method: 'bank_transfer',
    reference: 'E2E-006',
    sender_name: 'Lena Maier',
    note: 'Tattoo',
    client_id: 2,
    amount_cents: 22000,
  }),
];
const WALK_TXNS = ['E2E-007', 'E2E-006'];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const widthOf = async (loc: Locator) => Math.round((await loc.boundingBox())!.width);
const view = (page: Page) => page.locator('.invoicing-view');
const whoHeader = (page: Page) =>
  page
    .locator('[data-test="payments-panel"] table thead th', { hasText: 'Who and what for' })
    .first();

// The sidebar folds by a click on its logo, which needs the logo's image: the
// asset is answered after open()'s catch-all (the later route wins), then the
// page reloads.
async function collapseSidebar(page: Page): Promise<void> {
  await page.route(/\/api\/fetch-object\//, (r) =>
    r.fulfill({ status: 200, contentType: 'image/png', body: PNG })
  );
  await page.reload();
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  await page.locator('img.aspiring-hand-logo').click();
  await expect(page.locator('img.aspiring-hand-logo.collapsed')).toBeVisible();
  await expect.poll(() => widthOf(view(page))).toBe(1200);
}

test.describe('#15200 Transactions at 1440: a row is one or two lines, not three', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop widths; the phone layout is out of scope');

  for (const theme of ['light', 'dark'] as const) {
    test(`with the sidebar open, ${theme}: the walk's rows are two lines and "Who and what for" is 328px`, async ({
      page,
    }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await page.emulateMedia({ colorScheme: theme });
      await open(page, 1440, WALK);
      expect.soft(await widthOf(view(page)), 'the view reaches the right gutter').toBe(1176);
      expect.soft(await widthOf(whoHeader(page)), '"Who and what for"').toBe(328);
      for (const txn of WALK_TXNS) {
        const r = row(page, txn);
        await expect(r.locator('[data-test="row-detail"]')).toHaveText(
          `Banküberweisung (Bank transfer) · ${txn}`
        );
        // seenLines, not linesOf: a dot-join's line box spans its wrapped
        // lines, so counting range boxes reads a wrapped one as one line.
        expect
          .soft(await seenLines(r.locator('[data-test="row-who-what"]')), `${txn}: who and what`)
          .toHaveLength(1);
        expect
          .soft(await seenLines(r.locator('[data-test="row-detail"]')), `${txn}: the muted line`)
          .toHaveLength(1);
        for (const cell of await r.locator('td').all())
          expect
            .soft((await seenLines(cell)).length, `${txn}: a cell of the row`)
            .toBeLessThanOrEqual(2);
        // Two lines of text and the cell's padding, not three (74px on main).
        expect
          .soft(Math.round((await r.boundingBox())!.height), `${txn}: the row's height`)
          .toBeLessThan(60);
      }
    });
  }

  test("with the sidebar collapsed the view is 1200px, and no tab's table overflows", async ({
    page,
  }) => {
    await open(page, 1440, WALK);
    await collapseSidebar(page);
    expect(await widthOf(whoHeader(page)), '"Who and what for"').toBe(352);
    for (const txn of WALK_TXNS)
      expect(await seenLines(row(page, txn).locator('[data-test="row-detail"]'))).toHaveLength(1);
    for (const tab of ['Transactions', 'Invoices', 'Book', 'Clients']) {
      await page.getByRole('tab', { name: tab }).click();
      await page.waitForTimeout(300);
      const tables = page.locator('.invoicing-view table');
      for (const t of await tables.all()) {
        if (!(await t.isVisible())) continue;
        const [tw, sw, cw] = await t.evaluate((el) => [
          el.getBoundingClientRect().width,
          el.parentElement!.scrollWidth,
          el.parentElement!.clientWidth,
        ]);
        expect.soft(sw, `${tab}: no sideways scroll`).toBeLessThanOrEqual(cw + 1);
        expect
          .soft(Math.round(tw), `${tab}: the table is the view's width`)
          .toBeLessThanOrEqual(1200);
      }
    }
  });

  test("prose keeps its 1100px measure, and a paragraph's own measure still wins", async ({
    page,
  }) => {
    await open(page, 1440, WALK);
    await collapseSidebar(page);
    // The hint under the right-aligned selection buttons (no own measure).
    const hint = page.locator('[data-test="payments-panel"] .create__hint').first();
    await expect(hint).toBeVisible();
    expect(await hint.evaluate((el) => getComputedStyle(el).maxWidth)).toBe('1100px');
    // The hint sits under the right-aligned buttons and keeps their right edge.
    const h = (await hint.boundingBox())!;
    const v = (await view(page).boundingBox())!;
    expect(
      Math.abs(h.x + h.width - (v.x + v.width)),
      'the hint keeps the right edge'
    ).toBeLessThanOrEqual(1);
    await page.getByRole('tab', { name: 'Book' }).click();
    const counting = page.locator('.counting__line').first();
    await expect(counting).toBeVisible();
    expect(
      await counting.evaluate((el) => getComputedStyle(el).maxWidth),
      'the Book keeps its 70ch'
    ).not.toBe('1100px');
  });

  test('below about 1364px nothing changes: 1280 is the table at 168px, 1024 is cards', async ({
    page,
  }) => {
    await open(page, 1280, WALK);
    expect(await widthOf(view(page))).toBe(1016);
    expect(await widthOf(whoHeader(page)), '"Who and what for" at its floor').toBe(168);
    await page.setViewportSize({ width: 1024, height: 900 });
    await expect(
      page.locator('[data-test="payments-panel"] .data-table--cards').first()
    ).toBeVisible();
  });

  test("Jobs and Assets keep their 1100px cap: the change is the Invoices view's own", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route(/\/api\//, (route) =>
      json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } })
    );
    await seedAdminSession(page);
    for (const [path, sel] of [
      ['/member/personal/jobs', '.jobs-view'],
      ['/admin/assets', '.assets-view'],
    ]) {
      await page.goto(path);
      await expect(page.locator(sel)).toBeVisible();
      expect(await page.locator(sel).evaluate((el) => getComputedStyle(el).maxWidth), path).toBe(
        '1100px'
      );
    }
  });
});
