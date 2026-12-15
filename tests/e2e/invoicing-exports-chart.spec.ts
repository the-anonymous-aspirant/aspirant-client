import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { berlinMonthKey } from '../../src/components/invoicing/api.js';

// Below 640px Status and the issue dates sit behind "More filters" (system_3
// #12279 ruling 1); open it where it is drawn.
async function openMoreFilters(page: Page): Promise<void> {
  await page.locator('[data-test="more-filters"]').waitFor({ state: 'attached' });
  const door = page.locator('[data-test="more-filters-summary"]');
  if (await door.isVisible() && !(await page.locator('details.more-filters').evaluate((d) => (d as HTMLDetailsElement).open))) await door.click();
}

/** Invoices app, E3 (system_3 #8367-E3, #9897): the issued-invoices ZIP
 *  download (behind the §5 validation screen) and the invoices-per-month
 *  chart. Catch-all /api/ → 404 first. */

type Json = Record<string, any>;

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const inv = (id: number, issue: string) => ({ id, status: 'issued', client_name: 'Galerie Nord', invoice_number: `2026-00${id}`, issue_date: `${issue}T00:00:00Z`, service_date_from: `${issue}T00:00:00Z`, total_cents: 1000, currency: 'EUR' });

interface Fake {
  clients?: Json[];
  issued: Json[];
  validation: Json;
  requests: string[];
}

async function open(page: Page, fake: Fake, now = new Date('2026-09-15T12:00:00Z')): Promise<void> {
  await page.clock.setFixedTime(now);
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api/, '');
    fake.requests.push(path + url.search);
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'F', address: 'A', steuernummer: '1', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 4 } });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/clients' || path === '/invoicing/payments') return json(route, 200, { clients: fake.clients || [], payments: [] });
    if (path === '/invoicing/invoices') {
      // Honour ?status= the way the server does, so a filtered list differs from the unfiltered one.
      const st = url.searchParams.get('status');
      return json(route, 200, { invoices: st ? fake.issued.filter((i) => i.status === st) : fake.issued });
    }
    if (path === '/invoicing/validation') return json(route, 200, fake.validation);
    if (path === '/invoicing/export/invoices.zip') return route.fulfill({ status: 200, contentType: 'application/zip', body: 'PK' });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Invoices' }).click();
}

const newFake = (): Fake => ({
  issued: [inv(1, '2026-07-03'), inv(2, '2026-07-28'), inv(3, '2026-09-02')],
  validation: { ok: true, violations: [], warnings: [] },
  requests: [],
});

test.describe('#8367 Invoices app — ZIP download, chart', () => {
  test('the issued invoices ZIP downloads after a clean validation', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const zip = page.locator('[data-test="export-zip"]');
    await expect(zip).toHaveText('Invoice list (PDF)');
    const download = page.waitForEvent('download');
    await zip.click();
    expect((await download).suggestedFilename()).toMatch(/^Rechnungen-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/);
    expect(fake.requests).toContain('/invoicing/export/invoices.zip');
  });

  test('a violation blocks the download', async ({ page }) => {
    const fake = newFake();
    fake.validation = { ok: false, violations: [{ code: 'pdf_missing', message: 'Invoice 2026-003 has no PDF.' }], warnings: [] };
    await open(page, fake);
    await page.locator('[data-test="export-zip"]').click();
    await expect(page.locator('[data-test="validation-violations"]')).toContainText('Invoice 2026-003 has no PDF.');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    expect(fake.requests.some((r) => r.startsWith('/invoicing/export/'))).toBe(false);
  });

  test('the chart counts issued invoices per month, zero-filled to this month', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    const chart = page.locator('[data-test="invoices-chart"]');
    await expect(chart).toHaveAttribute('data-labels', 'Jul 2026,Aug 2026,Sep 2026');
    await expect(chart).toHaveAttribute('data-counts', '2,0,1');
    // #9972: one unfiltered read feeds the counts and the income.
    expect(fake.requests).toContain('/invoicing/invoices');
  });

  test('with nothing issued the chart says so', async ({ page }) => {
    const fake = newFake();
    fake.issued = [];
    await open(page, fake);
    await expect(page.locator('[data-test="invoices-chart-empty"]')).toBeVisible();
  });
});

// system_3 #9972 (operator c61586): clients over time (cumulative), EUR income
// and invoices issued per month, on one month axis. Income counts issued
// invoices only, like the invoice count. Dating (operator c61853, #10005):
// income and clients by the service period, invoices by the issue date.
const served = (id: number, client: number, service: string, issue: string, cents: number) => ({
  ...inv(id, issue), client_id: client, service_date_from: `${service}T00:00:00Z`, total_cents: cents,
});

test.describe('#9972 Invoices app: the statistics', () => {
  test('income and clients follow the service month, invoices the issue month, all on one axis', async ({ page }) => {
    const fake = newFake();
    fake.issued = [
      served(1, 1, '2026-06-20', '2026-07-03', 35000),
      served(2, 1, '2026-07-10', '2026-07-28', 12000),
      served(3, 2, '2026-08-25', '2026-09-02', 9000),
      // Cancelled and draft count for nothing: client 3 has no issued invoice.
      { ...served(4, 3, '2026-05-01', '2026-08-10', 50000), status: 'cancelled' },
      { ...served(5, 3, '2026-08-11', '2026-08-11', 7000), status: 'draft', invoice_number: null, issue_date: null },
    ];
    // A client with no invoice at all is not counted either.
    fake.clients = [{ id: 4, name: 'D', created_at: '2026-06-01T10:00:00Z' }];
    await open(page, fake);
    const chart = page.locator('[data-test="invoices-chart"]');
    await expect(chart).toHaveAttribute('data-labels', 'Jun 2026,Jul 2026,Aug 2026,Sep 2026');
    await expect(chart).toHaveAttribute('data-clients', '1,1,2,2');
    await expect(chart).toHaveAttribute('data-income', '350,120,90,0');
    await expect(chart).toHaveAttribute('data-counts', '0,2,0,1');
    for (const id of ['stat-clients', 'stat-income', 'stat-invoices']) {
      await expect(page.locator(`[data-test="${id}"] .asp-chart[data-rendered="true"]`)).toHaveCount(1);
    }
    await expect(page.locator('[data-test="stat-clients-range"]')).toHaveText(
      'Clients you have invoiced, counted from the month of their first invoice. 2 so far.',
    );
    await expect(page.locator('[data-test="stat-income-range"]')).toHaveText(
      // A month that has only begun is never the lowest (system_3 #12363 S12).
      'Issued invoices by the month the work was done. Cancelled invoices are left out. Lowest €90.00 in Aug, highest €350.00 in Jun. Sep so far: €0.00.',
    );
  });

  test('clients without an issued invoice leave the statistics empty', async ({ page }) => {
    const fake = newFake();
    fake.issued = [{ ...served(4, 3, '2026-05-01', '2026-08-10', 50000), status: 'cancelled' }];
    fake.clients = [{ id: 3, name: 'C', created_at: '2026-06-01T10:00:00Z' }];
    await open(page, fake);
    await expect(page.locator('[data-test="invoices-chart-empty"]')).toHaveText('No issued invoices yet.');
  });

  // design_agent on #10005: the shared month axis only pays off if the months
  // line up, so the plot areas and month positions are measured.
  for (const width of [1440, 390]) {
    test(`at ${width}px the three plot areas line up and a month sits at one x`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const fake = newFake();
      fake.issued = [served(1, 1, '2026-06-20', '2026-07-03', 35000), served(3, 2, '2026-08-25', '2026-09-02', 9000)];
      await open(page, fake);
      const ids = ['stat-clients', 'stat-income', 'stat-invoices'];
      const probe = async (id: string) => {
        const el = page.locator(`[data-test="${id}"] .asp-chart`);
        await expect(el).toHaveAttribute('data-month-x', /\d/);
        return {
          left: Number(await el.getAttribute('data-plot-left')),
          right: Number(await el.getAttribute('data-plot-right')),
          xs: (await el.getAttribute('data-month-x'))!.split(',').map(Number),
          top: (await el.boundingBox())!.x,
        };
      };
      const [c, i, n] = [await probe(ids[0]), await probe(ids[1]), await probe(ids[2])];
      for (const other of [i, n]) {
        expect(Math.abs(other.top + other.left - (c.top + c.left)), 'plot left edges').toBeLessThanOrEqual(1);
        expect(Math.abs(other.top + other.right - (c.top + c.right)), 'plot right edges').toBeLessThanOrEqual(1);
        other.xs.forEach((x, k) => expect(Math.abs(other.top + x - (c.top + c.xs[k])), `month ${k} x`).toBeLessThanOrEqual(1));
      }
      const totals = (await page.locator('[data-test="invoices-chart"]').getAttribute('data-clients'))!.split(',').map(Number);
      totals.slice(1).forEach((v, k) => expect(v, 'the running total never drops').toBeGreaterThanOrEqual(totals[k]));
    });
  }
});

// UX walk AM7 (system_3 #11024): each caption states its own figures in
// words — the low and high month, and the current month "so far" — and says
// cancelled invoices are left out, so a count that excludes them (the chart
// counts issued invoices only) no longer reads as disagreeing with a list
// that also shows a cancelled one. Bars and the line get headroom so the
// tallest mark no longer sits on the plot's edge.
test.describe('#11024 UX walk AM7: chart captions state real figures and give headroom', () => {
  // `open` fixes the clock at 2026-09-15 (set inside the helper, after any
  // clock call a test makes first), so September is "the current month" in
  // every fixture below.
  test('a caption names the lowest and highest month, the current month so far, and that cancelled invoices are left out', async ({ page }) => {
    const fake = newFake();
    fake.issued = [
      inv(1, '2026-07-05'),
      inv(2, '2026-09-10'),
      inv(3, '2026-09-11'),
      inv(4, '2026-09-12'),
      inv(5, '2026-09-13'),
      { ...inv(6, '2026-09-14'), status: 'cancelled' },
    ];
    await open(page, fake);
    const chart = page.locator('[data-test="invoices-chart"]');
    await expect(chart).toHaveAttribute('data-labels', 'Jul 2026,Aug 2026,Sep 2026');
    // Six invoices are dated September on the list; the chart's "4" is the
    // issued ones (the cancelled one left out), which the caption explains.
    await expect(chart).toHaveAttribute('data-counts', '1,0,4');
    await expect(page.locator('[data-test="stat-invoices-range"]')).toHaveText(
      'Issued invoices by the month of issue. Cancelled invoices are left out. Lowest 0 invoices in Aug, highest 4 invoices in Sep so far.',
    );
  });

  test('the tallest bar and the line keep clear of the plot edges', async ({ page }) => {
    // Chart.js animates a bar/point to its final position over ~1s; reduced
    // motion renders it there on the first frame, so afterRender's reading
    // is the settled one, not a mid-animation one, with no timing wait.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const fake = newFake();
    fake.issued = [served(1, 1, '2026-07-05', '2026-07-05', 35000), served(2, 2, '2026-09-10', '2026-09-10', 9000)];
    await open(page, fake);
    const probe = async (id: string) => {
      const el = page.locator(`[data-test="${id}"] .asp-chart`);
      await expect(el).toHaveAttribute('data-mark-top', /\d/);
      return {
        top: Number(await el.getAttribute('data-plot-top')),
        bottom: Number(await el.getAttribute('data-plot-bottom')),
        markTop: Number(await el.getAttribute('data-mark-top')),
        markBottom: Number(await el.getAttribute('data-mark-bottom')),
      };
    };
    for (const id of ['stat-income', 'stat-invoices']) {
      const { top, markTop } = await probe(id);
      expect(markTop - top, `${id}: the tallest bar clears the top edge`).toBeGreaterThan(2);
    }
    const line = await probe('stat-clients');
    expect(line.markTop - line.top, 'the line clears the top edge').toBeGreaterThan(2);
    expect(line.bottom - line.markBottom, 'the line clears the bottom edge').toBeGreaterThan(2);
  });
});

// system_3 #9948 (operator c61373: "I seem to only get one item?"): each export
// says what it holds and how many, before the click. The counts mirror the
// server's predicates (CSV: every numbered invoice; ZIP: issued only) and
// ignore the list filters, because the files do too.
test.describe('#9948 Invoices app — the exports say what they hold', () => {
  const mixed = (): Json[] => [
    inv(1, '2026-07-03'),
    inv(2, '2026-07-28'),
    { ...inv(3, '2026-08-01'), status: 'cancelled' },
    { ...inv(4, '2026-08-05'), status: 'draft', invoice_number: null, issue_date: null },
  ];

  test('captions count numbered invoices for the CSV and issued ones for the ZIP; drafts are in neither', async ({ page }) => {
    const fake = newFake();
    fake.issued = mixed();
    await open(page, fake);
    await expect(page.locator('[data-test="export-all-csv"]')).toHaveText('Invoice list (CSV)');
    await expect(page.locator('[data-test="export-zip"]')).toHaveText('Invoice list (PDF)');
    await expect(page.locator('[data-test="export-csv-scope"]')).toHaveText('3 invoices from all months, one row each: issued and cancelled. Drafts are left out.');
    await expect(page.locator('[data-test="export-zip-scope"]')).toHaveText('2 PDFs from all months, in a ZIP: issued invoices only. Cancelled ones and drafts are left out.');
    await expect(page.locator('[data-test="export-zip"]')).toHaveAttribute('aria-describedby', 'export-zip-scope');
    expect(fake.requests).toContain('/invoicing/invoices');
  });

  test('the counts ignore the list filters, because the files do', async ({ page }) => {
    const fake = newFake();
    fake.issued = mixed();
    await open(page, fake);
    await expect(page.locator('[data-test="export-csv-scope"]')).toContainText('3 invoices');
    await openMoreFilters(page);
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Draft' }).click();
    // Positive control: the list itself did filter down to the one draft.
    await expect(page.locator('[data-test="invoices-panel"]').getByText('Draft', { exact: true }).first()).toBeVisible();
    expect(fake.requests).toContain('/invoicing/invoices?status=draft');
    await expect(page.locator('[data-test="export-csv-scope"]')).toContainText('3 invoices');
    await expect(page.locator('[data-test="export-zip-scope"]')).toContainText('2 PDFs');
  });

  test('one of each reads in the singular; none says so', async ({ page }) => {
    const fake = newFake();
    fake.issued = [inv(1, '2026-07-03')];
    await open(page, fake);
    await expect(page.locator('[data-test="export-csv-scope"]')).toHaveText('1 invoice from all months, one row: issued and cancelled. Drafts are left out.');
    await expect(page.locator('[data-test="export-zip-scope"]')).toHaveText('1 PDF from all months, in a ZIP: issued invoices only. Cancelled ones and drafts are left out.');
    await expect(page.locator('[data-test="export-zip"]')).toBeEnabled();

    const empty = newFake();
    empty.issued = [];
    await open(page, empty);
    // At 0 the button is disabled and the caption is the reason.
    await expect(page.locator('[data-test="export-csv-scope"]')).toHaveText('No issued or cancelled invoices yet.');
    await expect(page.locator('[data-test="export-zip-scope"]')).toHaveText('No issued invoices yet.');
    await expect(page.locator('[data-test="export-all-csv"]')).toBeDisabled();
    await expect(page.locator('[data-test="export-zip"]')).toBeDisabled();
  });
});

// system_3 #14323 (UX walk AM.3): the list can show one month while the files
// hold every month, so each caption names its scope, "all months", the month
// control's own word for no filter (D2; §3.159 Decision 2).
test.describe('#14323 the export captions name all months', () => {
  // July: two issued. August: one cancelled, one draft. September: one issued.
  const book = (): Json[] => [
    inv(1, '2026-07-03'),
    inv(2, '2026-07-28'),
    { ...inv(3, '2026-08-01'), status: 'cancelled' },
    { ...inv(4, '2026-08-05'), status: 'draft', invoice_number: null, issue_date: null },
    inv(5, '2026-09-02'),
  ];
  const pickMonth = async (page: Page, name: string): Promise<void> => {
    await page.locator('[data-test="filter-month"]').click();
    await page.getByRole('option', { name, exact: true }).click();
  };

  test('with no month chosen, each caption says all months', async ({ page }) => {
    const fake = newFake();
    fake.issued = book();
    await open(page, fake);
    await expect(page.locator('[data-test="export-csv-scope"]')).toHaveText('4 invoices from all months, one row each: issued and cancelled. Drafts are left out.');
    await expect(page.locator('[data-test="export-zip-scope"]')).toHaveText('3 PDFs from all months, in a ZIP: issued invoices only. Cancelled ones and drafts are left out.');
  });

  test('with one month chosen, the list shows that month and the captions still count, and say, all months', async ({ page }) => {
    const fake = newFake();
    fake.issued = book();
    await open(page, fake);
    await pickMonth(page, 'September 2026');
    // Positive control: the list itself narrowed to September's one issued invoice.
    await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 1 issued shown');
    await expect(page.locator('[data-test="export-csv-scope"]')).toHaveText('4 invoices from all months, one row each: issued and cancelled. Drafts are left out.');
    await expect(page.locator('[data-test="export-zip-scope"]')).toHaveText('3 PDFs from all months, in a ZIP: issued invoices only. Cancelled ones and drafts are left out.');
  });

  test.describe('§3.90 captures', () => {
    test.skip(!process.env.EVIDENCE_DIR, 'evidence only');
    test.skip(({ isMobile }) => isMobile, 'the widths are set here');
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark'] as const) {
        test(`September chosen, the Export group at ${width}, ${theme}`, async ({ page }) => {
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme });
          await page.setViewportSize({ width, height: 900 });
          const fake = newFake();
          fake.issued = book();
          await open(page, fake);
          await pickMonth(page, 'September 2026');
          await expect(page.locator('[data-test="select-all-shown"]')).toContainText('Select all 1 issued shown');
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${process.env.EVIDENCE_DIR}/invoices-export-${width}-${theme}.png`, animations: 'disabled', fullPage: true });
        });
      }
    }
  });
});

// system_3 #12258: "Income per month" adds euros only, and its caption says
// how many invoices it left out. The other two charts still count them.
test.describe('#12258 Income per month counts euro invoices', () => {
  test('a dollar invoice is left out of the income and named in the caption', async ({ page }) => {
    const fake = newFake();
    fake.issued = [
      served(1, 1, '2026-07-10', '2026-07-28', 35000),
      { ...served(2, 2, '2026-07-12', '2026-07-30', 10000), currency: 'USD' },
      served(3, 1, '2026-09-01', '2026-09-02', 9000),
    ];
    await open(page, fake);
    const chart = page.locator('[data-test="invoices-chart"]');
    await expect(chart).toHaveAttribute('data-labels', 'Jul 2026,Aug 2026,Sep 2026');
    await expect(chart).toHaveAttribute('data-income', '350,0,90');
    await expect(chart).toHaveAttribute('data-counts', '2,0,1');
    await expect(chart).toHaveAttribute('data-clients', '2,2,2');
    await expect(page.locator('[data-test="stat-income-range"]')).toHaveText(
      'Issued invoices by the month the work was done. Cancelled invoices are left out. 1 invoice in another currency (USD) is not counted. Lowest €0.00 in Aug, highest €350.00 in Jul. Sep so far: €90.00.',
    );
  });

  test('two, in two currencies, are counted and named once each, in order', async ({ page }) => {
    const fake = newFake();
    fake.issued = [
      served(1, 1, '2026-07-10', '2026-07-28', 35000),
      { ...served(2, 2, '2026-07-12', '2026-07-30', 10000), currency: 'USD' },
      { ...served(3, 2, '2026-08-12', '2026-08-30', 10000), currency: 'GBP' },
      { ...served(4, 2, '2026-08-13', '2026-08-30', 10000), currency: 'USD' },
    ];
    await open(page, fake);
    await expect(page.locator('[data-test="stat-income-range"]')).toContainText('. 3 invoices in other currencies (GBP, USD) are not counted.');
  });
});

// system_3 #12282 (design_agent's spec, with its review's addendum): a month
// label never rotates (§3.122 P10). It wraps, "Jun" over "2026", and only
// wrapped labels that still collide leave some out. Money ticks are compact,
// written one way ("€1k" beside "€800"). Captions are sentences, left-aligned,
// each with its "so far". The three charts stay open (addendum point 3).
test.describe('#12282 chart labels wrap, never rotate; captions are sentences', () => {
  // A month of invoices from `first` to September 2026 (the fixed clock),
  // with totals that give the money axis a thousand.
  const monthly = (first: string, n: number): Json[] =>
    Array.from({ length: n }, (_, k) => {
      const d = new Date(`${first}-05T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() + k);
      const day = d.toISOString().slice(0, 10);
      return served(k + 1, (k % 3) + 1, day, day, 40000 + 20000 * (k % 4));
    });

  const axes = async (page: Page, id: string) => {
    const el = page.locator(`[data-test="${id}"] .asp-chart`);
    await expect(el).toHaveAttribute('data-shown-months', /\d/);
    return {
      rotation: Number(await el.getAttribute('data-label-rotation')),
      shown: (await el.getAttribute('data-shown-months'))!.split(','),
      yTicks: (await el.getAttribute('data-y-ticks'))!.split(','),
    };
  };

  for (const [width, months, first] of [
    [390, 6, '2026-04'],
    [360, 12, '2025-10'],
    [1440, 12, '2025-10'],
  ] as const) {
    test(`at ${width}px, ${months} months: no label rotates, each prints month over year, and the charts are open`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const fake = newFake();
      fake.issued = monthly(first, months);
      await open(page, fake);
      const labels = (await page.locator('[data-test="invoices-chart"]').getAttribute('data-labels'))!.split(',');
      expect(labels).toHaveLength(months);
      for (const id of ['stat-clients', 'stat-income', 'stat-invoices']) {
        await expect(page.locator(`[data-test="${id}"] .asp-chart[data-rendered="true"]`)).toBeVisible();
        const { rotation, shown } = await axes(page, id);
        expect(rotation, `${id}: label rotation`).toBe(0);
        // Each printed label is a month of the axis, in its order; some
        // may be left out, never all but one.
        expect(shown.length, `${id}: months printed`).toBeGreaterThan(1);
        const at = shown.map((m) => labels.indexOf(m));
        expect(at.every((i) => i >= 0), `${id}: ${shown}`).toBe(true);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
      }
      if (months === 6) {
        // Six fit at 390 once wrapped: none is left out.
        expect((await axes(page, 'stat-income')).shown).toEqual(labels);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  test('money ticks are compact and written one way: €1k, never €1.0k', async ({ page }) => {
    const fake = newFake();
    fake.issued = [served(1, 1, '2026-07-05', '2026-07-05', 170000), served(2, 2, '2026-08-05', '2026-08-05', 90000)];
    await open(page, fake);
    const { yTicks } = await axes(page, 'stat-income');
    // The step is Chart.js's. Whatever it picks, a whole thousand has no
    // ".0" and a tick under a thousand stays whole euros.
    expect(yTicks.some((t) => t.endsWith('k')), `${yTicks}`).toBe(true);
    for (const t of yTicks) expect(t).not.toMatch(/\.0k$/);
    for (const t of yTicks) expect(t).toMatch(/^€(\d+|\d+(\.[1-9])?k)$/);
  });

  test('the captions are sentences, left-aligned; a running total names no low or high', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const fake = newFake();
    fake.issued = [
      served(1, 1, '2026-06-20', '2026-07-03', 35000),
      served(2, 2, '2026-07-10', '2026-07-28', 12000),
      served(3, 3, '2026-09-01', '2026-09-02', 9000),
    ];
    await open(page, fake);
    await expect(page.locator('[data-test="stat-clients-range"]')).toHaveText('Clients you have invoiced, counted from the month of their first invoice. 3 so far.');
    await expect(page.locator('[data-test="stat-income-range"]')).toHaveText(
      'Issued invoices by the month the work was done. Cancelled invoices are left out. Lowest €0.00 in Aug, highest €350.00 in Jun. Sep so far: €90.00.',
    );
    await expect(page.locator('[data-test="stat-invoices-range"]')).toHaveText(
      // Every tied month is named (system_3 #12363 S7).
      'Issued invoices by the month of issue. Cancelled invoices are left out. Lowest 0 invoices in Jun and Aug, highest 2 invoices in Jul. Sep so far: 1 invoice.',
    );
    for (const id of ['stat-clients-range', 'stat-income-range', 'stat-invoices-range']) {
      const caption = page.locator(`[data-test="${id}"]`);
      await expect(caption).toHaveCSS('text-align', 'left');
      await expect(caption).not.toContainText(';');
      await expect(caption).not.toContainText('·');
      await expect(caption).toHaveText(/^[A-Z].*\.$/);
    }
  });

  // system_3 #12363 S29: on an axis of more than twelve months a month name
  // could be two months, so each named month carries its year; "so far"
  // still names the current one alone. The count chart, from September 2025.
  test('thirteen months: tied months are all named, each with its year', async ({ page }) => {
    const fake = newFake();
    // Issued per month, October 2025 to September 2026. September 2025 has
    // only the service date of October's invoice, so it opens the axis at 0.
    const perMonth: Array<[string, number]> = [
      ['2025-10', 1], ['2025-11', 2], ['2026-01', 1], ['2026-02', 1], ['2026-03', 3],
      ['2026-05', 1], ['2026-06', 2], ['2026-07', 1], ['2026-08', 1], ['2026-09', 1],
    ];
    let id = 0;
    fake.issued = perMonth.flatMap(([month, n]) =>
      Array.from({ length: n }, () => {
        id += 1;
        const service = id === 1 ? '2025-09-10' : `${month}-05`;
        return served(id, 1, service, `${month}-05`, 10000);
      }),
    );
    await open(page, fake);
    const chart = page.locator('[data-test="invoices-chart"]');
    await expect(chart).toHaveAttribute('data-counts', '0,1,2,0,1,1,3,0,1,2,1,1,1');
    await expect(page.locator('[data-test="stat-invoices-range"]')).toHaveText(
      'Issued invoices by the month of issue. Cancelled invoices are left out. Lowest 0 invoices in Sep 2025, Dec 2025 and Apr 2026, highest 3 invoices in Mar 2026. Sep so far: 1 invoice.',
    );
  });

  test('one month, the current one, reads as its "so far" alone', async ({ page }) => {
    const fake = newFake();
    fake.issued = [served(1, 1, '2026-09-01', '2026-09-02', 9000)];
    await open(page, fake);
    await expect(page.locator('[data-test="stat-income-range"]')).toHaveText(
      'Issued invoices by the month the work was done. Cancelled invoices are left out. Sep so far: €90.00.',
    );
    await expect(page.locator('[data-test="stat-clients-range"]')).toHaveText('Clients you have invoiced, counted from the month of their first invoice. 1 so far.');
  });
});

// system_3 #12269 (the #11498 review's C3-15): the charts' current month, the
// one they call "so far", is the month in Berlin. At 23:30 UTC on the last
// day of a month it is already 01:30 on the 1st in Berlin, and the UTC month
// is still the one before.
test.describe('#12269 the charts\' current month is Berlin\'s', () => {
  test('berlinMonthKey reads the month in Berlin, not in UTC', () => {
    const lateOnTheThirtieth = new Date('2026-06-30T23:30:00Z');
    expect(lateOnTheThirtieth.getUTCMonth() + 1).toBe(6);
    expect(berlinMonthKey(lateOnTheThirtieth)).toBe('2026-07');
    // Winter time: one hour ahead, and the year turns.
    expect(berlinMonthKey(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01');
    expect(berlinMonthKey(new Date('2026-12-31T22:30:00Z'))).toBe('2026-12');
    expect(berlinMonthKey(new Date('2026-07-01T00:30:00Z'))).toBe('2026-07');
    expect(berlinMonthKey('2026-06-30T21:59:59Z')).toBe('2026-06');
    expect(berlinMonthKey('')).toBe('');
  });

  test('the invoices chart runs to the Berlin month at 23:30 UTC on its last day', async ({ page }) => {
    await open(page, newFake(), new Date('2026-09-30T23:30:00Z'));
    const chart = page.locator('[data-test="invoices-chart"]');
    await expect(chart).toHaveAttribute('data-labels', 'Jul 2026,Aug 2026,Sep 2026,Oct 2026');
    await expect(chart).toHaveAttribute('data-counts', '2,0,1,0');
  });
});

// system_3 #14329 (UX walk AM.6): a month at zero on Invoices' two bar charts
// draws the Book's flat mark (#12888), so a zero month does not read as a
// month with no data. Income is zero in Sep; invoices issued are zero in Jun
// and Aug. "Shows" means the bar stands at least 1px tall and a pixel in the
// two rows above the baseline is within 4 (largest channel difference,
// 0–255) of the colour at the middle of a non-zero bar of the same chart.
test.describe('#14329 a month at zero on Invoices draws its mark', () => {
  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`at ${width} in ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        const fake = newFake();
        fake.issued = [
          served(1, 1, '2026-06-20', '2026-07-03', 35000),
          served(2, 1, '2026-07-10', '2026-07-28', 12000),
          served(3, 2, '2026-08-25', '2026-09-02', 9000),
        ];
        await open(page, fake);
        const chart = page.locator('[data-test="invoices-chart"]');
        await expect(chart).toHaveAttribute('data-income', '350,120,90,0');
        await expect(chart).toHaveAttribute('data-counts', '0,2,0,1');
        for (const [id, values] of [['stat-income', [350, 120, 90, 0]], ['stat-invoices', [0, 2, 0, 1]]] as const) {
          const wrap = page.locator(`[data-test="${id}"] .asp-chart`);
          await expect(wrap).toHaveAttribute('data-bars', /\[/);
          const sample = () =>
            wrap.evaluate((el, values) => {
              const bars: number[][] = JSON.parse((el as HTMLElement).dataset.bars || '[]')[0] || [];
              const canvas = el.querySelector('canvas') as HTMLCanvasElement;
              const ctx = canvas.getContext('2d')!;
              const scale = canvas.width / canvas.getBoundingClientRect().width;
              const tall = values.findIndex((v) => v > 0);
              const [tx, ttop, tbase] = bars[tall];
              const ink = ctx.getImageData(Math.floor(tx * scale), Math.floor(((ttop + tbase) / 2) * scale), 1, 1).data;
              return values.flatMap((v, j) => {
                if (v !== 0) return [];
                const [x, top, base, w] = bars[j];
                const x0 = Math.floor((x - w / 4) * scale);
                const y0 = Math.floor((base - 2) * scale);
                const rows = Math.max(1, Math.floor((base - 1) * scale) - y0 + 1);
                const img = ctx.getImageData(x0, y0, Math.max(1, Math.floor((w / 2) * scale)), rows).data;
                let best = 255;
                for (let p = 0; p < img.length; p += 4) {
                  best = Math.min(best, Math.max(...[0, 1, 2].map((c) => Math.abs(img[p + c] - ink[c]))));
                }
                const height = Math.round((base - top) * 10) / 10;
                return [height >= 1 && best <= 4 ? `${j}: shows` : `${j}: height ${height}, off-ink ${best}`];
              });
            }, values as unknown as number[]);
          const expected = values.flatMap((v, j) => (v === 0 ? [`${j}: shows`] : []));
          await expect.poll(sample, { message: id }).toEqual(expected);
        }
      });
    }
  }
});
