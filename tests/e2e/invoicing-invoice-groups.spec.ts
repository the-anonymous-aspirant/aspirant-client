import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { groupInvoicesByMonth } from '../../src/components/invoicing/listGroups.js';

// Below 640px Status and the issue dates sit behind "More filters" (system_3
// #12279 ruling 1); open it where it is drawn.
async function openMoreFilters(page: Page): Promise<void> {
  await page.locator('[data-test="more-filters"]').waitFor({ state: 'attached' });
  const door = page.locator('[data-test="more-filters-summary"]');
  if (await door.isVisible() && !(await page.locator('details.more-filters').evaluate((d) => (d as HTMLDetailsElement).open))) await door.click();
}

/** The invoice list folds by month, drafts first (design_conventions §3.145,
 *  system_3 #10622-A2 / #10818). The module half runs with no page. The page
 *  half uses an in-memory fake that applies the server's own filters (status,
 *  client search); a catch-all /api/ → 404 is registered first. */

type Json = Record<string, any>;

const inv = (id: number, status: string, number: string | null, issued: string | null, client = 'Galerie Nord') => ({
  id, status, client_id: 1, client_name: client, invoice_number: number,
  issue_date: issued ? `${issued}T00:00:00Z` : null,
  service_date_from: '2026-08-01T00:00:00Z', service_date_to: '2026-08-01T00:00:00Z',
  vat_rate_bp: 1900, total_cents: 1000 * id, currency: 'EUR',
});

test.describe('#10818 listGroups: invoices by month', () => {
  test('Drafts first, months newest first, newest first within a month, a cancelled one in its month', () => {
    const groups = groupInvoicesByMonth([
      inv(1, 'issued', '2026-001', '2026-09-03'),
      inv(2, 'draft', null, null),
      inv(3, 'cancelled', '2026-003', '2026-11-02'),
      inv(4, 'issued', '2026-004', '2026-11-20'),
      inv(5, 'draft', null, null),
      inv(6, 'issued', '2026-002', '2026-10-11'),
      inv(7, 'issued', '2026-005', '2026-11-20'),
    ]);
    expect(groups.map((g) => [g.key, g.label, g.rows.map((r: Json) => r.id)])).toEqual([
      // Drafts with the same work dates: the newer draft first (system_3 #12280).
      ['drafts', 'Drafts', [5, 2]],
      ['2026-11', 'November 2026', [7, 4, 3]],
      ['2026-10', 'October 2026', [6]],
      ['2026-09', 'September 2026', [1]],
    ]);
    // Counts are the rows each group holds.
    expect(groups.reduce((n, g) => n + g.rows.length, 0)).toBe(7);
  });

  test('no drafts, no Drafts group; no rows, no groups', () => {
    expect(groupInvoicesByMonth([inv(1, 'issued', '2026-001', '2026-09-03')]).map((g) => g.key)).toEqual(['2026-09']);
    expect(groupInvoicesByMonth([])).toEqual([]);
  });
});

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

interface Fake {
  invoices: Json[];
  issueDate: string;
}

const newFake = (): Fake => ({
  invoices: [
    inv(8, 'draft', null, null),
    inv(9, 'draft', null, null, 'Studio Erfunden'),
    inv(7, 'issued', '2026-007', '2026-11-18'),
    inv(6, 'cancelled', '2026-006', '2026-11-05'),
    inv(5, 'issued', '2026-005', '2026-11-03', 'Studio Erfunden'),
    inv(4, 'issued', '2026-004', '2026-10-21'),
    inv(3, 'issued', '2026-003', '2026-10-02', 'Studio Erfunden'),
    inv(2, 'issued', '2026-002', '2026-09-12'),
  ],
  // An issue lands in an OLD month on purpose, to show that month opening.
  issueDate: '2026-09-28',
});

async function open(page: Page, fake: Fake): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-20T12:00:00Z'));
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'F', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 8 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2', email: '', paypal_email: '' }] });
    if (path === '/invoicing/payments') return json(route, 200, { payments: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/invoices' && method === 'GET') {
      const status = url.searchParams.get('status');
      const q = (url.searchParams.get('q') || '').toLowerCase();
      return json(route, 200, {
        invoices: fake.invoices.filter((i) => (!status || i.status === status) && (!q || i.client_name.toLowerCase().includes(q))),
      });
    }
    const m = path.match(/^\/invoicing\/invoices\/(\d+)(\/issue)?$/);
    if (m) {
      const row = fake.invoices.find((i) => i.id === Number(m[1]))!;
      if (m[2] && method === 'POST') Object.assign(row, { status: 'issued', invoice_number: '2026-008', number: 8, issue_date: `${fake.issueDate}T00:00:00Z` });
      const items = [{ id: 1, position: 1, description: 'Wandbild', quantity_milli: 1000, unit_price_cents: row.total_cents, line_total_cents: row.total_cents }];
      // Each invoice covers one payment of its total: a draft that covers no
      // payment has no "Issue invoice…" (system_3 #12274).
      const covered = {
        id: row.id, kind: 'incoming', entry: 'manual', source: 'manual', transaction_id: `M-${row.id}`, method: 'bank_transfer',
        reference: '', paid_on: '2026-09-01T00:00:00Z', currency: 'EUR', gross_cents: row.total_cents, sender_name: row.client_name,
        sender_email: '', note: 'Wandbild', category: 'paid_work', client_id: 1, on_invoice: true, on_issued_invoice: row.status !== 'draft',
        invoice: null,
      };
      return json(route, 200, { invoice: row, line_items: items, payments: [covered], warnings: [] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await expect(page.locator('[data-test="invoice-group"]').first()).toBeVisible();
  // A draft waits in August, its work month, so the tab opens there
  // (system_3 #12278 ruling 7); with none it opens on All months. These
  // tests are about the whole list.
  const month = page.getByRole('combobox', { name: 'Work done in' });
  if (fake.invoices.some((i) => i.status === 'draft')) {
    await expect(month).toContainText('August 2026');
    await month.click();
    await page.getByRole('option', { name: 'All months', exact: true }).click();
  }
  await expect(month).toContainText('All months');
}

const groups = (page: Page) => page.locator('[data-test="invoice-group"]');
const group = (page: Page, key: string) => page.locator(`[data-test="invoice-group"][data-group="${key}"]`);
const summary = (page: Page, key: string) => group(page, key).locator('[data-test="invoice-group-summary"]');
const openStates = (page: Page) =>
  groups(page).evaluateAll((els) => els.map((e) => `${e.getAttribute('data-group')}:${(e as HTMLDetailsElement).open ? 'open' : 'folded'}`));
const visibleRows = (page: Page) => page.locator('[data-test="invoice-row"]:visible');
const tick = (page: Page, number: string) => page.getByRole('checkbox', { name: `Select invoice ${number}` });
const selectAll = (page: Page) => page.locator('[data-test="select-all-shown"]');
const mergeScope = (page: Page) => page.locator('[data-test="export-merged-scope"]');

test.describe('#10818 the invoice list folds by month', () => {
  test('Drafts and the newest month start open; older months are folded, each with its count', async ({ page }) => {
    await open(page, newFake());
    expect(await openStates(page)).toEqual(['drafts:open', '2026-11:open', '2026-10:folded', '2026-09:folded']);
    await expect(summary(page, 'drafts')).toHaveText('Drafts · 2');
    await expect(summary(page, '2026-11')).toHaveText('Issued November 2026 · 3 invoices');
    await expect(summary(page, '2026-10')).toHaveText('Issued October 2026 · 2 invoices');
    await expect(summary(page, '2026-09')).toHaveText('Issued September 2026 · 1 invoice');
    // The count is the rows the group renders; only open groups show theirs.
    await expect(group(page, '2026-11').locator('[data-test="invoice-row"]')).toHaveCount(3);
    await expect(visibleRows(page)).toHaveCount(5);
    // Newest first within the month, the cancelled one in its month.
    await expect(group(page, '2026-11').locator('[data-test="invoice-row"]').nth(0)).toContainText('2026-007');
    await expect(group(page, '2026-11').locator('[data-test="invoice-row"]').nth(2)).toContainText('2026-005');
    await expect(group(page, '2026-11').locator('[data-test="invoice-row"][data-status="cancelled"]')).toContainText('2026-006');
  });

  test('a client search opens every group, and clearing it brings back zir state from before', async ({ page }) => {
    await open(page, newFake());
    // Zir own choice first: ze opens October.
    await summary(page, '2026-10').click();
    expect(await openStates(page)).toEqual(['drafts:open', '2026-11:open', '2026-10:open', '2026-09:folded']);

    await page.locator('[data-test="filter-search"]').fill('Galerie');
    await expect(summary(page, '2026-11')).toHaveText('Issued November 2026 · 2 invoices');
    expect(await openStates(page)).toEqual(['drafts:open', '2026-11:open', '2026-10:open', '2026-09:open']);
    await expect(visibleRows(page)).toHaveCount(5);

    await page.locator('[data-test="filter-search"]').fill('');
    await expect(summary(page, '2026-11')).toHaveText('Issued November 2026 · 3 invoices');
    expect(await openStates(page)).toEqual(['drafts:open', '2026-11:open', '2026-10:open', '2026-09:folded']);
  });

  test('a status filter opens every group too', async ({ page }) => {
    await open(page, newFake());
    await openMoreFilters(page);
    await page.locator('[data-test="filter-status"]').click();
    await page.getByRole('option', { name: 'Issued', exact: true }).click();
    await expect(groups(page)).toHaveCount(3);
    expect(await openStates(page)).toEqual(['2026-11:open', '2026-10:open', '2026-09:open']);
    await expect(visibleRows(page)).toHaveCount(5);
  });

  test('"Select all" counts only open groups, and folding a group drops its ticks', async ({ page }) => {
    await open(page, newFake());
    // November is open with two issued invoices; October and September are folded.
    await expect(selectAll(page)).toContainText('Select all 2 issued shown');
    await summary(page, '2026-10').click();
    await expect(selectAll(page)).toContainText('Select all 4 issued shown');

    await tick(page, '2026-004').check();
    await tick(page, '2026-007').check();
    await expect(mergeScope(page)).toHaveText('2 selected invoices in one PDF, in number order.');

    // Folding October takes its ticked invoice out of the selection.
    await summary(page, '2026-10').click();
    await expect(group(page, '2026-10')).not.toHaveAttribute('open', '');
    await expect(selectAll(page)).toContainText('Select all 2 issued shown');
    await expect(mergeScope(page)).toHaveText('1 selected invoice in one PDF.');
    // Reopening it does not bring the tick back.
    await summary(page, '2026-10').click();
    await expect(tick(page, '2026-004')).not.toBeChecked();
    await expect(tick(page, '2026-007')).toBeChecked();
  });

  test('a draft issued from the editor lands in its month, which opens with the row in view', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await expect(group(page, '2026-09')).not.toHaveAttribute('open', '');
    await group(page, 'drafts').locator('[data-test="invoice-row"]').first().click();
    await expect(page.locator('[data-test="invoice-editor"][data-status="draft"]')).toBeVisible();
    await page.locator('[data-test="draft-issue"]').click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="issue-confirm-button"]').click();
    await expect(page.locator('[data-test="invoice-number"]')).toHaveText('2026-008');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('[data-test="invoice-editor"]')).toHaveCount(0);

    await expect(summary(page, 'drafts')).toHaveText('Drafts · 1');
    await expect(summary(page, '2026-09')).toHaveText('Issued September 2026 · 2 invoices');
    await expect(group(page, '2026-09')).toHaveAttribute('open', '');
    await expect(group(page, '2026-09').locator('[data-test="invoice-row"]', { hasText: '2026-008' })).toBeInViewport();
    // October, which ze never touched, stays folded.
    await expect(group(page, '2026-10')).not.toHaveAttribute('open', '');
  });

  test('a month ze opened or folded stays that way when the list reloads', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await summary(page, '2026-10').click();
    await summary(page, '2026-11').click();
    expect(await openStates(page)).toEqual(['drafts:open', '2026-11:folded', '2026-10:open', '2026-09:folded']);
    // Issuing a draft reloads the list; the issued one lands in September.
    await group(page, 'drafts').locator('[data-test="invoice-row"]').first().click();
    await page.locator('[data-test="draft-issue"]').click();
    await page.waitForTimeout(700); // past the 600 ms an armed button waits (system_3 #12313)
    await page.locator('[data-test="issue-confirm-button"]').click();
    await expect(page.locator('[data-test="invoice-number"]')).toHaveText('2026-008');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(summary(page, '2026-09')).toHaveText('Issued September 2026 · 2 invoices');
    expect(await openStates(page)).toEqual(['drafts:open', '2026-11:folded', '2026-10:open', '2026-09:open']);
  });

  test('on desktop the columns line up from one group to the next', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'tables are the desktop layout; a phone shows cards');
    await open(page, newFake());
    await summary(page, '2026-10').click();
    const edges = (key: string) =>
      group(page, key).locator('thead th').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left * 10) / 10));
    const november = await edges('2026-11');
    // The row's door is the last column (§3.159 Decision 3, system_3 #11501).
    expect(november).toHaveLength(8);
    expect(new Set(november).size).toBe(8);
    expect(await edges('2026-10')).toEqual(november);
    expect(await edges('drafts')).toEqual(november);
  });

  test('a list with one group shows it open', async ({ page }) => {
    const fake = newFake();
    fake.invoices = [inv(2, 'issued', '2026-002', '2026-09-12'), inv(3, 'issued', '2026-003', '2026-09-20')];
    await open(page, fake);
    expect(await openStates(page)).toEqual(['2026-09:open']);
    await expect(visibleRows(page)).toHaveCount(2);
  });
});

/** #11021, UX walk AM4: the card's only date used to be the unlabelled work
 *  date, with no issue date even though the filters above work on it; a
 *  draft read "Draft" twice (its number slot and its status badge). */
test.describe('#11021 UX walk AM4: labelled dates and a draft named by its client', () => {
  test('on a phone a card labels the work date, adds the issue date once issued, and names a draft by its client', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-safari', 'cards are the phone layout; desktop shows a table');
    const fake = newFake();
    fake.invoices = [
      inv(9, 'draft', null, null, 'Studio Erfunden'),
      inv(7, 'issued', '2026-007', '2026-11-18'),
    ];
    await open(page, fake);
    const draftRow = page.locator('[data-test="invoice-row"][data-invoice-id="9"]');
    // The identity line is the client, once, not "Draft" repeated; the
    // status badge is still the only place that reads "Draft".
    await expect(draftRow).toContainText('Studio Erfunden');
    await expect(draftRow.getByText('Draft', { exact: true })).toHaveCount(1);
    await expect(draftRow).toContainText('Work done 1 Aug 2026');
    await expect(draftRow).not.toContainText('Issued');

    const issuedRow = page.locator('[data-test="invoice-row"][data-invoice-id="7"]');
    await expect(issuedRow).toContainText('2026-007');
    await expect(issuedRow).toContainText('Work done 1 Aug 2026 · Issued 18 Nov 2026');
  });

  // #12280 amends this: a draft's Number cell reads "—" and its client is in
  // the Client column, once (§3.173 Decision 33).
  test('on desktop a draft has no number, its client is in Client, and the date columns are Work done and Issued', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'tables are the desktop layout; a phone shows cards');
    const fake = newFake();
    fake.invoices = [
      inv(9, 'draft', null, null, 'Studio Erfunden'),
      inv(7, 'issued', '2026-007', '2026-11-18'),
    ];
    await open(page, fake);
    const headings = await page.locator('[data-test="invoice-group"][data-group="drafts"] thead th').allInnerTexts();
    expect(headings).toContain('Work done');
    expect(headings).not.toContain('Service');
    const draftRow = page.locator('[data-test="invoice-row"][data-invoice-id="9"]');
    await expect(draftRow.locator('td').nth(1)).toHaveText('—');
    await expect(draftRow.locator('td').nth(3)).toHaveText('Studio Erfunden');
    await expect(draftRow.getByText('Studio Erfunden', { exact: true })).toHaveCount(1);
    const issuedRow = page.locator('[data-test="invoice-row"][data-invoice-id="7"]');
    await expect(issuedRow.locator('td').nth(1)).toHaveText('2026-007');
  });
});

/** system_3 #12280: a draft's client name filled the Number column, a long
 *  one wrapping to seven lines; the rows were three heights (a draft, a
 *  cancelled one and an issued one); drafts kept no order. §3.173 Decision 33
 *  and REVIEW4's Fix lines rule it. The name below is invented. */
test.describe('#12280 the list rows: a draft has no number, one row height, drafts newest work first', () => {
  const LONG = 'Atelier für Gestaltung und Kommunikation Beispielhausen Nord-West GmbH & Co. KG';
  const worked = (row: Json, from: string, to: string) => ({
    ...row, service_date_from: `${from}T00:00:00Z`, service_date_to: `${to}T00:00:00Z`,
  });
  const row = (page: Page, id: number) => page.locator(`[data-test="invoice-row"][data-invoice-id="${id}"]`);
  const heightOf = async (page: Page, id: number) => Math.round((await row(page, id).boundingBox())!.height);

  test('drafts are ordered by their first day of work, newest first, then the newer draft, then none', () => {
    const [drafts] = groupInvoicesByMonth([
      worked(inv(1, 'draft', null, null), '2026-09-01', '2026-09-30'),
      // A range that started in July sits below a single day in August,
      // though it ended later: one date files it and orders it (c81030).
      worked(inv(2, 'draft', null, null), '2026-07-28', '2026-09-03'),
      worked(inv(3, 'draft', null, null), '2026-08-20', '2026-08-20'),
      worked(inv(4, 'draft', null, null), '2026-09-01', '2026-09-30'),
      { ...inv(5, 'draft', null, null), service_date_from: null, service_date_to: null },
    ]);
    expect(drafts.key).toBe('drafts');
    expect(drafts.rows.map((r: Json) => r.id)).toEqual([4, 1, 3, 2, 5]);
  });

  test('on desktop a draft reads "—" for its number and names its client once, in Client', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'tables are the desktop layout; a phone shows cards');
    const fake = newFake();
    fake.invoices = [inv(9, 'draft', null, null, LONG), inv(7, 'issued', '2026-007', '2026-11-18', LONG)];
    await open(page, fake);
    const number = row(page, 9).locator('td').nth(1);
    await expect(number).toHaveText('—');
    await expect(number.locator('[data-test="draft-number"]')).toHaveCount(1);
    await expect(row(page, 9).getByText(LONG, { exact: true })).toHaveCount(1);
    // The door still names the draft by its client for a screen reader, with
    // its work and its total (system_3 #13001 ruling 3).
    await expect(row(page, 9).locator('[data-test="invoice-open"]')).toHaveAttribute('aria-label', `Open draft for ${LONG}, work done 1 Aug 2026, €90.00`);
    // A draft is no taller than an issued invoice for the same client: the
    // name wraps only where an issued row's would.
    expect(await heightOf(page, 9)).toBeLessThanOrEqual(await heightOf(page, 7));
  });

  test('on desktop a draft, a cancelled and an issued row are one height, and a cancelled total is struck through', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'tables are the desktop layout; a phone shows cards');
    const fake = newFake();
    fake.invoices = [
      inv(9, 'draft', null, null),
      inv(3, 'cancelled', '2026-003', '2026-11-02'),
      inv(7, 'issued', '2026-007', '2026-11-18'),
    ];
    await open(page, fake);
    const issued = await heightOf(page, 7);
    expect(await heightOf(page, 9)).toBe(issued);
    expect(await heightOf(page, 3)).toBe(issued);
    // The rows with no tick box keep its gutter, hidden from a screen reader.
    for (const id of [9, 3]) {
      const gutter = row(page, id).locator('[data-test="select-gutter"]');
      await expect(gutter).toHaveAttribute('aria-hidden', 'true');
      expect(Math.round((await gutter.boundingBox())!.width)).toBeGreaterThanOrEqual(44);
    }
    const style = (id: number) =>
      row(page, id).locator('[data-test="invoice-total"]').evaluate((e) => {
        const cs = getComputedStyle(e);
        return { line: cs.textDecorationLine, color: cs.color };
      });
    const [cancelled, live] = [await style(3), await style(7)];
    expect(cancelled.line).toContain('line-through');
    expect(live.line).not.toContain('line-through');
    expect(cancelled.color).not.toBe(live.color);
  });

  test('on desktop the columns take the ruled widths, and where Client cannot keep its floor the cards show with the tick and Open', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'tables are the desktop layout; a phone shows cards');
    const fake = newFake();
    fake.invoices = [inv(9, 'draft', null, null, LONG), inv(3, 'cancelled', '2026-003', '2026-11-02'), inv(7, 'issued', '2026-007', '2026-11-18')];
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, fake);
    // c81030: tick 2.5rem, Number 8ch + padding, Status 7rem, Work done
    // 12.5rem, Issued and Total 7.5rem, the door 5.5rem; Client the rest.
    const widths = await group(page, '2026-11').locator('thead th').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
    expect([widths[0], widths[1], widths[2], widths[4], widths[5], widths[6], widths[7]]).toEqual([40, 80, 112, 200, 120, 120, 88]);
    expect(widths[3]).toBeGreaterThanOrEqual(168);
    await expect(group(page, '2026-11').locator('thead th').nth(3)).toHaveClass(/data-table__th--identity/);
    // A 1024px viewport leaves Client under its 24ch floor: the cards.
    await page.setViewportSize({ width: 1024, height: 900 });
    await expect(page.locator('.data-table--cards').first()).toBeVisible();
    await expect(row(page, 7).getByRole('checkbox', { name: 'Select invoice 2026-007' })).toBeVisible();
    await expect(row(page, 7).locator('[data-test="invoice-open"]')).toBeVisible();
    await expect(row(page, 9).locator('[data-test="invoice-open"]')).toHaveAttribute('aria-label', `Open draft for ${LONG}, work done 1 Aug 2026, €90.00`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test('on a phone a draft card gives its client the top line, then the badge and the door, then the dates and amount', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-safari', 'cards are the phone layout; desktop shows a table');
    const fake = newFake();
    fake.invoices = [inv(9, 'draft', null, null, LONG), inv(3, 'cancelled', '2026-003', '2026-11-02')];
    await open(page, fake);
    const card = row(page, 9);
    const client = card.locator('[data-test="draft-card-client"]');
    const badge = card.locator('.badge').first();
    const door = card.locator('[data-test="card-door"]');
    const amount = card.locator('[data-test="invoice-total"]');
    const [cb, nb, bb, db, ab] = await Promise.all(
      [card, client, badge, door, amount].map(async (l) => (await l.boundingBox())!),
    );
    // The name has the card's content width; nothing shares its lines.
    expect(nb.width).toBeGreaterThan(cb.width - 48);
    expect(bb.y).toBeGreaterThanOrEqual(nb.y + nb.height - 1);
    expect(Math.abs(bb.y + bb.height / 2 - (db.y + db.height / 2))).toBeLessThan(4);
    expect(ab.y).toBeGreaterThanOrEqual(bb.y + bb.height - 1);
    await expect(card.getByText(LONG, { exact: true })).toHaveCount(1);
    await expect(card.getByText('Draft', { exact: true })).toHaveCount(1);
    // The cancelled card's amount is struck through too.
    expect(await row(page, 3).locator('[data-test="invoice-total"]').evaluate((e) => getComputedStyle(e).textDecorationLine))
      .toContain('line-through');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
