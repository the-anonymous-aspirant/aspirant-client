import { test, expect, type Page, type Route, type Locator } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** One card for a money movement on a phone (system_3 #12287, from the
 *  #11498 invoicing review, D1-3, D1-4, D1-13, D1-14, W1-5).
 *  On Transactions and the Book a card reads: who and amount; date · source
 *  and "Edit"; what it was for; the category, then the client only when it
 *  is not the payer or is missing. The payer's email and a hand entry's method
 *  and reference are not on the card. A bare tick box has a 44x44 area that
 *  ticks and opens nothing. "Generate invoice" is 44px tall. Facts joined by a
 *  dot hold together as phrases, and no line starts or ends with a dot.
 *  Catch-all /api/ → 404 is registered first, so no call leaves the page. */

type Json = Record<string, any>;

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const LONG_CLIENT = 'Atelier für Wandmalerei und Restaurierung historischer Fassaden Nordberlin GmbH';

const clients = [
  { id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin', email: 'info@galerie.test', paypal_email: 'pay@galerie.test' },
  { id: 2, name: LONG_CLIENT, address: 'Hofweg 9\n10115 Berlin', email: '', paypal_email: '', instagram_url: 'https://www.instagram.com/atelier.wandmalerei.nordberlin', telegram_url: 'https://t.me/atelier_wandmalerei_nordberlin' },
];

const payment = (id: number, over: Json = {}) => ({
  id, kind: 'incoming', entry: 'manual', source: 'manual', method: 'bank_transfer', reference: `E2E-00${id}`,
  transaction_id: `M-e2e-${id}`, paid_on: `2026-09-${String(10 + id).padStart(2, '0')}T00:00:00Z`, created_at: '2026-09-29T09:00:00Z',
  currency: 'EUR', gross_cents: 6000 * id, sender_name: 'Galerie Nord', sender_email: '', note: 'Wandbild (klein)',
  category: 'paid_work', client_id: 1, on_invoice: false, on_issued_invoice: false, invoice: null, ...over,
});

// The fold pairs of REVIEW3 point 1: the pinned hand-entered pair, and two
// imported PayPal Paid-work cards with an email line today.
const handPair = [payment(7, { paid_on: '2026-09-28T00:00:00Z' }), payment(6, { paid_on: '2026-09-12T00:00:00Z' })];
const importedPair = handPair.map((p) => ({ ...p, entry: 'import', source: 'paypal', method: '', reference: '', sender_email: 'pay@galerie.test', transaction_id: `PP-e2e-${p.id}` }));

// A card of every shape the rulings name.
const shapes = [
  // The payer is the client: the name once.
  payment(1),
  // Another payer for the client: "Paid work · Galerie Nord".
  payment(2, { sender_name: 'Mara Esempio', note: 'Portrait' }),
  // No client, uncategorised, the open state: three facts on one line.
  payment(3, { sender_name: 'Tomasz Zieliński', client_id: null, category: 'uncategorised', note: 'Kartenzahlung' }),
  // A long client name: the facts take more than one line at 360.
  payment(4, { sender_name: 'Hannah Groß', client_id: 2, category: 'uncategorised', note: 'Fassade' }),
  // A gift: "Gift · no client · No invoice needed".
  payment(5, { sender_name: 'Oma Esempio', client_id: null, category: 'gift', note: '' }),
];

const expense = { id: 101, kind: 'outgoing', entry: 'import', source: 'n26', transaction_id: 'N26-e1', paid_on: '2026-09-20T00:00:00Z', created_at: '2026-09-20T09:00:00Z', currency: 'EUR', amount_cents: 4599, reference: 'Colorificio Esempio', note: 'Pagamento con carta', category: 'materials and supplies', client_id: null };

const issued = (id: number, number: string, issue: string) => ({
  id, status: 'issued', client_id: 2, client_name: LONG_CLIENT, invoice_number: number, issue_date: `${issue}T00:00:00Z`,
  service_date_from: '2026-09-15T00:00:00Z', service_date_to: '2026-09-15T00:00:00Z', vat_rate_bp: 0, total_cents: 35000, currency: 'EUR',
});

async function mock(page: Page, { payments = shapes as Json[], expenses = [expense] as Json[], profileComplete = true, fullName = 'Flower Example' } = {}): Promise<void> {
  // A fixed 2026 day (#15430): the fixtures' invoice_number_prefix is '2026', and from
  // 1 January the Issuer line rightly adds "Invoice numbers still start with 2026."
  // (yearPrefix.js), which these layout and text checks do not expect.
  await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    if (path === '/invoicing/profile') {
      return json(route, 200, { saved: true, profile: { full_name: fullName, address: 'Beispielstraße 1\n10117 Berlin', steuernummer: profileComplete ? '12/345/67890' : '', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 2 } });
    }
    if (path === '/invoicing/clients') return json(route, 200, { clients });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: [issued(100, '2026-014', '2026-11-24')] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: [{ id: 1, name: 'materials and supplies', counts_as: 'materials and supplies', builtin: true, created_at: '2026-01-01T00:00:00Z' }] });
    if (path === '/invoicing/book/selection') {
      return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function open(page: Page, width: number, height: number, opts?: Parameters<typeof mock>[1]): Promise<void> {
  await page.setViewportSize({ width, height });
  await mock(page, opts);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
}

const tab = async (page: Page, name: string) => {
  await page.getByRole('tab', { name }).click();
};

const card = (page: Page, txn: string) => page.locator(`.payment-card[data-txn="${txn}"]`);

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

// Every dot-joined line in `scope`: for each dot, whether it is seen (it is
// clipped at a line's start), and whether the text after it starts on its
// line. A dot that is seen with nothing after it on its line ends that line.
const dotFacts = (scope: Locator) =>
  scope.evaluate((root) => {
    const out: { line: string; seen: boolean; textOnItsLine: boolean }[] = [];
    for (const join of root.querySelectorAll('.dot-join')) {
      const clip = join.getBoundingClientRect().left;
      for (const sep of join.querySelectorAll('.dot-join__sep')) {
        const s = sep.getBoundingClientRect();
        const seen = s.right > clip + 1;
        const range = document.createRange();
        range.setStartAfter(sep);
        range.setEndAfter(sep.parentElement!.lastChild!);
        const first = [...range.getClientRects()].find((r) => r.width > 0);
        out.push({ line: (join.textContent || '').replace(/\s+/g, ' ').trim(), seen, textOnItsLine: !!first && Math.abs(first.top + first.height / 2 - (s.top + s.height / 2)) < s.height / 2 });
      }
    }
    return out;
  });

// A fact's own text (its dot left out): its line boxes, and where they sit
// against the line's clip edges. Design check 2 (c81470): a long fact wraps
// inside itself, and no line of it, the first included, starts in the band
// the dots are clipped in.
const factText = (fact: Locator) =>
  fact.evaluate((el) => {
    const join = el.closest('.dot-join')!.getBoundingClientRect();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const rects: DOMRect[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement!.closest('.dot-join__sep') || !(n.textContent || '').trim()) continue;
      const r = document.createRange();
      r.selectNodeContents(n);
      rects.push(...[...r.getClientRects()].filter((x) => x.width > 0));
    }
    return {
      lines: new Set(rects.map((r) => Math.round(r.top))).size,
      minLeft: Math.min(...rects.map((r) => r.left)) - join.left,
      maxRight: Math.max(...rects.map((r) => r.right)) - join.right,
    };
  });

const lineCount = (el: Locator) => el.evaluate((e) => {
  const tops = new Set([...e.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
  return tops.size;
});

test.describe('#12287 a payment card on a phone', () => {
  for (const [width, height] of [[390, 844], [360, 740]] as const) {
    test(`at ${width}px a card whose payer is its client prints the name once, with no email, method or reference`, async ({ page }) => {
      await open(page, width, height, { payments: [...shapes, ...importedPair.map((p) => ({ ...p, id: p.id + 20, transaction_id: `PP-x-${p.id}` }))] });
      const one = card(page, 'M-e2e-1');
      expect(((await one.textContent()) || '').split('Galerie Nord').length - 1).toBe(1);
      await expect(one.locator('[data-test="row-category-client"]')).toHaveText('Paid work');
      await expect(one.locator('[data-test="row-client"]')).toHaveCount(0);
      await expect(one).not.toContainText('E2E-001');
      await expect(one.locator('[data-test="payment-manual"]')).toHaveCount(0);
      const imported = card(page, 'PP-x-7');
      await expect(imported).not.toContainText('pay@galerie.test');
      // Another payer: the client follows the category; no client: "no client".
      await expect(card(page, 'M-e2e-2').locator('[data-test="row-client"]')).toHaveText('Galerie Nord');
      await expect(card(page, 'M-e2e-3').locator('[data-test="row-client"]')).toHaveText('no client');
      expect(await noSideScroll(page)).toBe(true);
    });

    test(`at ${width}px the door word is the right end of line 2 on Transactions and the Book`, async ({ page }) => {
      await open(page, width, height);
      const check = async (body: Locator, dateLine: Locator) => {
        const door = await body.locator('[data-test="card-door"]').first().boundingBox();
        const date = await dateLine.boundingBox();
        const box = await body.boundingBox();
        expect(door && date && box).toBeTruthy();
        expect(Math.abs((door!.y + door!.height / 2) - (date!.y + date!.height / 2))).toBeLessThan(4);
        expect(box!.x + box!.width - (door!.x + door!.width)).toBeLessThan(2);
      };
      const t = card(page, 'M-e2e-1');
      await check(t.locator('[data-test="card-body"]'), t.locator('[data-test="row-date-line"]'));
      await tab(page, 'Book');
      const b = page.locator('[data-test="book-row"]').first();
      await expect(b).toBeVisible();
      await check(b.locator('[data-test="card-body"]'), b.locator('[data-test="book-card-date-line"]'));
    });

    test(`at ${width}px the Book's card reads as Transactions': who, date · source, what, category · client, invoice last`, async ({ page }) => {
      await open(page, width, height, { payments: [payment(2, { sender_name: 'Mara Esempio', note: 'Portrait', entry: 'import', source: 'paypal', invoice: { id: 100, invoice_number: '2026-014', status: 'issued' }, on_invoice: true, on_issued_invoice: true }), payment(1)] });
      await tab(page, 'Book');
      const rows = page.locator('[data-test="book-row"]');
      await expect(rows).toHaveCount(3);
      const lines = (r: Locator) => r.locator('[data-test="card-body"] > *').evaluateAll((els) => els.map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim()));
      const mara = rows.filter({ hasText: 'Mara Esempio' });
      const got = await lines(mara);
      expect(got[0]).toMatch(/^Mara Esempio\s*€120\.00$/);
      // On issued invoice 2026-014, so its door reads "Open", as on
      // Transactions (system_3 #14322, UX walk 2026-12-14 AM.2).
      expect(got[1]).toMatch(/^12 Sep 2026 · PayPal\s*Open$/);
      expect(got[2]).toBe('Portrait');
      expect(got[3]).toBe('Paid work · Galerie Nord');
      expect(got).toHaveLength(5);
      expect(got[4]).toMatch(/2026-014/);
      // The payer is the client: no client on line 4.
      expect((await lines(rows.filter({ hasText: 'Wandbild' }).first()))[3]).toBe('Paid work');
      // An expense: no client, and no "no client".
      const out = rows.filter({ hasText: 'Colorificio Esempio' });
      expect((await lines(out))[3]).toBe('Materials and supplies');
      await expect(out.locator('[data-test="book-expense-receipt"]')).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
    });

    test(`at ${width}px a tap anywhere in the tick box's 44x44 area ticks it and opens nothing`, async ({ page }) => {
      await open(page, width, height);
      const c = card(page, 'M-e2e-1');
      await c.scrollIntoViewIfNeeded();
      const box = c.getByRole('checkbox');
      const area = await c.locator('.card-check .checkbox').boundingBox();
      const tick = await box.boundingBox();
      const who = await c.locator('[data-test="row-who"]').boundingBox();
      expect(area!.width).toBeGreaterThanOrEqual(44);
      expect(area!.height).toBeGreaterThanOrEqual(44);
      // The area is centred on the box, and ends before the name begins.
      expect(Math.abs(area!.x + area!.width / 2 - (tick!.x + tick!.width / 2))).toBeLessThan(1);
      expect(Math.abs(area!.y + area!.height / 2 - (tick!.y + tick!.height / 2))).toBeLessThan(1);
      expect(area!.x + area!.width).toBeLessThanOrEqual(who!.x);
      // Design check 1 (c81455, c81470): the area stays inside its own card,
      // so no corner is in the gap or on the card above or below.
      const own = (await c.boundingBox())!;
      console.log(`#12287 at ${width}px the tick area is ${(area!.y - own.y).toFixed(1)}px below its card's top edge and ${(own.x + own.width - area!.x - area!.width).toFixed(1)}px inside its right`);
      expect(area!.y).toBeGreaterThanOrEqual(own.y);
      expect(area!.x).toBeGreaterThanOrEqual(own.x);
      expect(area!.y + area!.height).toBeLessThanOrEqual(own.y + own.height);
      const others = page.locator('.payment-card:not([data-txn="M-e2e-1"]) input[type="checkbox"]');
      const corners = [[1, 1], [area!.width - 1, 1], [1, area!.height - 1], [area!.width - 1, area!.height - 1]];
      for (const [dx, dy] of corners) {
        const was = await box.isChecked();
        await page.mouse.click(area!.x + dx, area!.y + dy);
        await expect(box).toBeChecked({ checked: !was });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(await others.evaluateAll((els) => els.filter((e) => (e as HTMLInputElement).checked).length), 'no other card is ticked').toBe(0);
      }
      // The name, just past the area, is the card's: it opens Edit payment.
      await page.mouse.click(who!.x + 2, who!.y + who!.height / 2);
      await expect(page.getByRole('dialog', { name: /Edit payment/ })).toBeVisible();
    });

    test(`at ${width}px "Generate invoice" is 44px tall`, async ({ page }) => {
      await open(page, width, height);
      const gen = await card(page, 'M-e2e-1').locator('[data-test="row-generate"]').boundingBox();
      expect(gen!.height).toBeGreaterThanOrEqual(44);
    });

    test(`at ${width}px no dot-joined line starts or ends with a dot, and a phrase holds together`, async ({ page }) => {
      await open(page, width, height, { profileComplete: false, fullName: 'Flower Example Atelier für Wandbilder und Fassaden' });
      const facts = [...await dotFacts(page.locator('[data-test="payments-panel"]')), ...await dotFacts(page.locator('[data-test="profile-card"]'))];
      // Transactions' state lines, and the Issuer line while a field is missing.
      expect(facts.length).toBeGreaterThanOrEqual(5);
      for (const f of facts) if (f.seen) expect(f.textOnItsLine, `a dot ends a line in "${f.line}"`).toBe(true);
      // At 360 the long client takes its own line, with no dot before it.
      const long = card(page, 'M-e2e-4');
      if (width === 360) expect(facts.some((f) => f.line.includes(LONG_CLIENT) && !f.seen)).toBe(true);
      for (const txn of ['M-e2e-3', 'M-e2e-4', 'M-e2e-5']) {
        const state = card(page, txn).locator('[data-test="row-invoice-state"]');
        if (await state.count()) expect(await lineCount(state), `${txn}'s state`).toBe(1);
      }
      await expect(long.locator('[data-test="row-client"]')).toHaveText(LONG_CLIENT);
      await tab(page, 'Invoices');
      const inv = page.locator('[data-test="invoice-row"]').first();
      await expect(inv).toBeVisible();
      for (const f of await dotFacts(inv)) if (f.seen) expect(f.textOnItsLine, `a dot ends a line in "${f.line}"`).toBe(true);
      await tab(page, 'Clients');
      const cl = page.locator('[data-test="client-row"][data-client-id="2"]');
      await expect(cl).toBeVisible();
      const social = await dotFacts(cl);
      expect(social.length).toBe(1);
      for (const f of social) if (f.seen) expect(f.textOnItsLine, `a dot ends a line in "${f.line}"`).toBe(true);
      expect(await noSideScroll(page)).toBe(true);
    });
  }

  // Design check 2 (c81470): at 360, a 100-character category, a 79-character
  // client and a long issuer name each wrap inside themselves; none of their
  // text, on any line, sits in the clipped band or past the line's end.
  test('at 360px a long fact wraps inside itself and is never clipped', async ({ page }) => {
    const longCategory = 'Materialien für Wandbilder, Fassadenfarben, Pinsel, Gerüstmiete und Transport zur Baustelle Nordberg';
    expect([...longCategory]).toHaveLength(100);
    const longName = 'Flower Example, Atelier für Wandbilder und Fassadenmalerei, Berlin-Mitte Nord';
    await open(page, 360, 740, {
      profileComplete: false,
      fullName: longName,
      payments: [...shapes, payment(8, { sender_name: 'Hannah Groß', client_id: 2, note: 'Fassade' })],
      expenses: [{ ...expense, category: longCategory }],
    });
    const facts: [string, Locator][] = [
      ['the client on Transactions', card(page, 'M-e2e-4').locator('[data-test="row-client"]').locator('xpath=..')],
      ['the issuer name', page.locator('[data-test="profile-card"] .issuer-line__name')],
    ];
    for (const [name, fact] of facts) {
      const f = await factText(fact);
      console.log(`#12287 ${name}: ${JSON.stringify(f)}`);
      expect(f.lines, `${name} wraps`).toBeGreaterThanOrEqual(2);
      expect(f.minLeft, `${name} starts inside the line`).toBeGreaterThanOrEqual(-0.5);
      expect(f.maxRight, `${name} ends inside the line`).toBeLessThanOrEqual(0.5);
    }
    // The Missing badge after the name wraps inside itself too: its words are
    // never cut by the line's clip, and it ends before Edit.
    const badge = await factText(page.locator('[data-test="profile-card"] .issuer-line__pair .dot-join__line > *').nth(1));
    console.log(`#12287 the Missing badge: ${JSON.stringify(badge)}`);
    expect(badge.minLeft, 'the badge starts inside the line').toBeGreaterThanOrEqual(-0.5);
    expect(badge.maxRight, 'the badge ends inside the line').toBeLessThanOrEqual(0.5);
    const [pairRight, editLeft] = await Promise.all([
      page.locator('[data-test="profile-card"] .issuer-line__pair').evaluate((e) => e.getBoundingClientRect().right),
      page.locator('[data-test="profile-card"] [data-test="profile-edit"]').evaluate((e) => e.getBoundingClientRect().left),
    ]);
    expect(pairRight, 'the badge never runs under Edit').toBeLessThanOrEqual(editLeft);
    expect(await noSideScroll(page)).toBe(true);
    await tab(page, 'Book');
    await expect(page.locator('[data-test="book-row"]').first()).toBeVisible();
    const bookFacts: [string, Locator][] = [
      ['the 100-character category', page.locator('[data-test="book-row"][data-type="out"] [data-test="book-card-category"] .dot-join__line > *').first()],
      ['the client on the Book', page.locator('[data-test="book-card-client"]', { hasText: 'Atelier' }).locator('xpath=..')],
    ];
    for (const [name, fact] of bookFacts) {
      const f = await factText(fact);
      console.log(`#12287 ${name}: ${JSON.stringify(f)}`);
      expect(f.lines, `${name} wraps`).toBeGreaterThanOrEqual(2);
      expect(f.minLeft, `${name} starts inside the line`).toBeGreaterThanOrEqual(-0.5);
      expect(f.maxRight, `${name} ends inside the line`).toBeLessThanOrEqual(0.5);
    }
    for (const f of await dotFacts(page.locator('[data-test="book-panel"]'))) if (f.seen) expect(f.textOnItsLine, `a dot ends a line in "${f.line}"`).toBe(true);
    expect(await noSideScroll(page)).toBe(true);
  });

  // REVIEW3 point 1: the fold test is 390x844 only, on both pairs.
  for (const [name, pair] of [['hand-entered', handPair], ['imported', importedPair]] as const) {
    test(`at 390x844 the second card of the ${name} pair ends above the fold`, async ({ page }) => {
      await open(page, 390, 844, { payments: pair as Json[], expenses: [] });
      const cards = page.locator('[data-test="payment-row"]');
      await expect(cards).toHaveCount(2);
      const bottom = await cards.nth(1).evaluate((el) => el.getBoundingClientRect().bottom);
      console.log(`#12287 ${name} pair: the second card ends at ${bottom.toFixed(1)} of 844`);
      expect(bottom).toBeLessThanOrEqual(844);
    });
  }
});
