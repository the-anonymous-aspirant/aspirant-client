import { test, expect, type Page, type Route, type Locator } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** The Invoices list: a namesake's draft carries its label, and its door says
 *  which draft (system_3 #13001, §3.175 Decision 10). An in-memory fake
 *  answers every /api call in the browser; it filters `q` as the server does,
 *  a case-insensitive substring over `client_name`. Every bracket check reads
 *  only the Client cells and the cards' client lines: a row's whole text also
 *  holds the badge's legend and the exports' "(CSV)". Invented records only. */

type Json = Record<string, any>;

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const client = (id: number, name: string, address = '', email = '') => ({ id, name, address, email, paypal_email: '' });

const draft = (id: number, clientId: number | null, name: string, extra: Json = {}) => ({
  id, status: 'draft', client_id: clientId, client_name: name, invoice_number: null, issue_date: null,
  service_date_from: '2026-11-03T00:00:00Z', service_date_to: '2026-11-28T00:00:00Z',
  vat_rate_bp: 0, total_cents: 35000, currency: 'EUR', ...extra,
});

// Numbers stay at 8 characters, so the Number column keeps its width.
const issued = (id: number, clientId: number, name: string, number: string, status = 'issued') => ({
  id, status, client_id: clientId, client_name: name, invoice_number: number, issue_date: '2026-11-18T00:00:00Z',
  service_date_from: '2026-11-03T00:00:00Z', service_date_to: '2026-11-03T00:00:00Z',
  vat_rate_bp: 0, total_cents: 12000, currency: 'EUR',
});

const MARA_H = client(1, 'Mara Esempio', 'Hauptstraße 5\n10115 Berlin');
const MARA_N = client(2, 'Mara Esempio');
const LUCA = client(3, 'Luca Beispiel', 'Weg 1\n10115 Berlin');

interface Fake {
  clients: Json[];
  invoices: Json[];
  requests: string[];
}

const namesakes = (): Fake => ({
  clients: [MARA_H, MARA_N, LUCA],
  invoices: [
    draft(11, 1, 'Mara Esempio'),
    draft(12, 2, 'Mara Esempio', { total_cents: 12000 }),
    issued(21, 1, 'Mara Esempio', '2026-015'),
    issued(22, 2, 'Mara Esempio', '2026-016'),
  ],
  requests: [],
});

async function open(page: Page, fake: Fake, width = 1440, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00Z'));
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    fake.requests.push(`${req.method()} ${url.pathname}${url.search} ${req.postData() || ''}`);
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'F', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 17 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/payments') return json(route, 200, { payments: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/invoices' && req.method() === 'GET') {
      const status = url.searchParams.get('status');
      const q = (url.searchParams.get('q') || '').toLowerCase();
      return json(route, 200, {
        invoices: fake.invoices.filter((i) => (!status || i.status === status) && (!q || String(i.client_name || '').toLowerCase().includes(q))),
      });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${req.method()} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await expect(page.locator('[data-test="invoice-group"]').first()).toBeVisible();
  // Every group on screen: "All months", each group open.
  const month = page.getByRole('combobox', { name: 'Work done in' });
  if (!(await month.textContent())?.includes('All months')) {
    await month.click();
    await page.getByRole('option', { name: 'All months', exact: true }).click();
  }
  await expect(month).toContainText('All months');
  for (const summary of await page.locator('details[data-test="invoice-group"]:not([open]) > summary').all()) await summary.click();
}

const row = (page: Page, id: number) => page.locator(`[data-test="invoice-row"][data-invoice-id="${id}"]:visible`);
// The Client cell of a table row (or of the design system's stacked card).
const clientCell = (page: Page, id: number) => row(page, id).locator('td.data-table__td--identity, td.data-table__card-cell--identity').first();
// A card's client line: a draft's first line, or an issued card's second.
const cardClient = (page: Page, id: number) => row(page, id).locator('[data-test="draft-card-client"], .invoice-card__client');
const door = (page: Page, id: number) => row(page, id).locator('[data-test="invoice-open"]');
const isTable = (page: Page) => page.locator('table.data-table thead th').first().isVisible();

/** Where a label's name and fact sit: their first client rects, and the left
 *  of the place's content box. */
async function geometry(place: Locator) {
  return place.evaluate((el) => {
    const fact = el.querySelector('[data-test="client-fact"]') as HTMLElement;
    const name = fact.previousElementSibling as HTMLElement;
    const cs = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const f = fact.getClientRects()[0];
    const n = name.getClientRects()[0];
    return {
      contentLeft: box.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth),
      contentWidth: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
      factLeft: f.left, factTop: f.top, factMid: (f.top + f.bottom) / 2,
      nameTop: n.top, nameMid: (n.top + n.bottom) / 2,
    };
  });
}

test.describe('#13001 a namesake draft carries its label', () => {
  test('at 1440 the drafts\' Client cells read the labels, on one line when they fit; issued rows keep the name', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'one browser draws the table at 1440');
    await open(page, namesakes());
    await expect(clientCell(page, 11)).toHaveText('Mara Esempio (Hauptstraße 5)');
    await expect(clientCell(page, 12)).toHaveText('Mara Esempio (no postal address)');
    const g = await geometry(clientCell(page, 11));
    expect(Math.abs(g.factMid - g.nameMid)).toBeLessThan(4);
    // Guard: an issued row names the client as issued, with no fact.
    await expect(clientCell(page, 21)).toHaveText('Mara Esempio');
    await expect(clientCell(page, 22)).toHaveText('Mara Esempio');
  });

  test('at 390 the draft cards\' first lines read the labels; issued cards keep the name', async ({ page }) => {
    await open(page, namesakes(), 390, 844);
    await expect(cardClient(page, 11)).toHaveText('Mara Esempio (Hauptstraße 5)');
    await expect(cardClient(page, 12)).toHaveText('Mara Esempio (no postal address)');
    // Guard.
    await expect(cardClient(page, 21)).toHaveText('Mara Esempio');
    await expect(cardClient(page, 22)).toHaveText('Mara Esempio');
  });

  test('guard: an issued invoice whose client was renamed shows the name it was issued with, and no fact', async ({ page }) => {
    const fake = namesakes();
    fake.invoices.push(issued(23, 1, 'Mara Vecchio', '2026-017'));
    await open(page, fake, 390, 844);
    await expect(cardClient(page, 23)).toHaveText('Mara Vecchio');
  });

  test('at 1200 in the table, the fact of "Mara Esempio (no postal address)" starts its line', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'the table at 1200');
    await open(page, namesakes(), 1200, 900);
    expect(await isTable(page)).toBe(true);
    const cell = clientCell(page, 12);
    await expect(cell).toHaveText('Mara Esempio (no postal address)');
    expect(await cell.evaluate((e) => e.closest('tr') !== null)).toBe(true);
    expect(Math.abs((await cell.boundingBox())!.width - 176)).toBeLessThanOrEqual(1);
    const g = await geometry(cell);
    expect(Math.abs(g.factLeft - g.contentLeft)).toBeLessThanOrEqual(1);
    expect(g.factTop).toBeGreaterThan(g.nameTop);
  });

  test('at 360 the fact of "Mara Esempio (no postal address)" starts the draft card\'s next line, and nothing scrolls sideways', async ({ page }) => {
    await open(page, namesakes(), 360, 780);
    const line = cardClient(page, 12);
    await expect(line).toHaveText('Mara Esempio (no postal address)');
    const g = await geometry(line);
    expect(Math.abs(g.factLeft - g.contentLeft)).toBeLessThanOrEqual(1);
    expect(g.factTop).toBeGreaterThan(g.nameTop);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test('at 645 in the stacked cards, a long label\'s fact starts a line', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'the design system\'s stacked cards at 645');
    const fake: Fake = {
      clients: [
        client(1, 'Mara-Sophie Esempio-Fittizio', 'Rechtsanwaltskanzlei Beispiel & Partner mbB\nWeg 1\n10115 Berlin'),
        client(2, 'Mara-Sophie Esempio-Fittizio', 'Hohenzollerndamm 123a\n10717 Berlin'),
      ],
      invoices: [draft(11, 1, 'Mara-Sophie Esempio-Fittizio'), draft(12, 2, 'Mara-Sophie Esempio-Fittizio')],
      requests: [],
    };
    await open(page, fake, 645, 900);
    await expect(page.locator('.data-table--cards').first()).toBeVisible();
    const cell = clientCell(page, 11);
    await expect(cell).toHaveText('Mara-Sophie Esempio-Fittizio (Rechtsanwaltskanzlei Beispiel & Partner mbB)');
    const g = await geometry(cell);
    expect(Math.round(g.contentWidth)).toBeGreaterThan(400);
    expect(Math.abs(g.factLeft - g.contentLeft)).toBeLessThanOrEqual(1);
    expect(g.factTop).toBeGreaterThan(g.nameTop);
  });

  test('at 1200 an email fact wider than the cell wraps inside it and never runs out of it', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'the table at 1200');
    const fake: Fake = {
      clients: [client(1, 'Kanzlei Beispiel', '', 'kontakt@rechtsanwaltskanzlei-beispiel.example'), client(2, 'Kanzlei Beispiel', '', 'buero@beispiel.example')],
      invoices: [draft(11, 1, 'Kanzlei Beispiel'), draft(12, 2, 'Kanzlei Beispiel')],
      requests: [],
    };
    await open(page, fake, 1200, 900);
    expect(await isTable(page)).toBe(true);
    const cell = clientCell(page, 11);
    await expect(cell).toHaveText('Kanzlei Beispiel (kontakt@rechtsanwaltskanzlei-beispiel.example)');
    const outside = await cell.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].filter((r) => r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5)).length;
    });
    expect(outside).toBe(0);
  });
});

test.describe('#13001 a draft\'s door says which draft', () => {
  test('two drafts of one client with the same work and different totals have different names', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'the table\'s doors');
    await open(page, {
      clients: [MARA_H, MARA_N],
      invoices: [draft(11, 1, 'Mara Esempio'), draft(13, 1, 'Mara Esempio', { total_cents: 12000 })],
      requests: [],
    });
    await expect(door(page, 11)).toHaveAccessibleName('Open draft for Mara Esempio (Hauptstraße 5), work done 3 Nov 2026 – 28 Nov 2026, €350.00');
    await expect(door(page, 13)).toHaveAccessibleName('Open draft for Mara Esempio (Hauptstraße 5), work done 3 Nov 2026 – 28 Nov 2026, €120.00');
  });

  test('no work start leaves the work out; no client reads "Open draft"; an issued door keeps its number', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'the table\'s doors');
    await open(page, {
      clients: [MARA_H, MARA_N],
      invoices: [
        draft(11, 1, 'Mara Esempio', { service_date_from: null }),
        draft(14, null, '', { client_name: null }),
        issued(21, 1, 'Mara Esempio', '2026-015'),
      ],
      requests: [],
    });
    await expect(door(page, 11)).toHaveAccessibleName('Open draft for Mara Esempio (Hauptstraße 5), €350.00');
    await expect(door(page, 14)).toHaveAccessibleName('Open draft, work done 3 Nov 2026 – 28 Nov 2026, €350.00');
    // Guards: an empty Client cell, and the issued door.
    await expect(clientCell(page, 14)).toHaveText('');
    await expect(door(page, 21)).toHaveAccessibleName('Open 2026-015');
  });

  test('guard: on a phone a draft with no client reads "Draft"', async ({ page }) => {
    await open(page, { clients: [MARA_H], invoices: [draft(14, null, '', { client_name: null })], requests: [] }, 390, 844);
    await expect(cardClient(page, 14)).toHaveText('Draft');
  });
});

test.describe('#13001 sorting, searching, and the guards', () => {
  test('sorting the Drafts table by Client puts the namesakes together, ordered by their facts', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'the table\'s sort');
    await open(page, {
      clients: [MARA_N, MARA_H, LUCA, client(4, 'Mara Esempiola')],
      invoices: [draft(12, 2, 'Mara Esempio'), draft(15, 4, 'Mara Esempiola'), draft(11, 1, 'Mara Esempio'), draft(16, 3, 'Luca Beispiel')],
      requests: [],
    });
    const drafts = page.locator('[data-test="invoice-group"][data-group="drafts"]');
    await drafts.getByRole('button', { name: /^Sort by Client/ }).click();
    const ids = await drafts.locator('[data-test="invoice-row"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-invoice-id')));
    expect(ids).toEqual(['16', '11', '12', '15']);
  });

  test('guard: a book with no namesakes shows no bracket in any client cell or card line', async ({ page }) => {
    await open(page, {
      clients: [MARA_H, LUCA],
      invoices: [draft(11, 1, 'Mara Esempio'), draft(16, 3, 'Luca Beispiel'), issued(21, 1, 'Mara Esempio', '2026-015')],
      requests: [],
    }, testInfoWidth());
    const texts = await page.locator('td.data-table__td--identity:visible, td.data-table__card-cell--identity:visible, [data-test="draft-card-client"]:visible, .invoice-card__client:visible').allTextContents();
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((t) => t.includes('('))).toEqual([]);
  });

  test('guard: a draft whose client the page\'s book does not hold shows its client_name', async ({ page }) => {
    await open(page, { clients: [MARA_H, MARA_N], invoices: [draft(17, 9, 'Mara Esempio')], requests: [] }, 390, 844);
    await expect(cardClient(page, 17)).toHaveText('Mara Esempio');
  });

  test('guard: the search stays by name, and no request carries a fact', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'the search, once');
    const fake = namesakes();
    await open(page, fake);
    const search = page.locator('[data-test="filter-search"] input, input[data-test="filter-search"]').first();
    await search.fill('Mara');
    await expect.poll(() => fake.requests.some((r) => r.includes('q=Mara'))).toBe(true);
    await expect(row(page, 11)).toHaveCount(1);
    await expect(row(page, 12)).toHaveCount(1);
    await search.fill('haupt');
    await expect.poll(() => fake.requests.some((r) => r.includes('q=haupt'))).toBe(true);
    await expect(page.locator('[data-test="invoice-row"][data-status="draft"]:visible')).toHaveCount(0);
    expect(fake.requests.filter((r) => /Hauptstra|no postal address|no%20postal/i.test(r.replace(/q=haupt/g, '')))).toEqual([]);
  });
});

function testInfoWidth(): number {
  return test.info().project.name === 'chromium' ? 1440 : 390;
}
