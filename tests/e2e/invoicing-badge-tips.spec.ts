import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** The Invoices app's status badges say what the app means (system_3
 *  #12291, review REVIEW4 under that number). The design system's default
 *  legend is the console's: a draft is not "archived / blocked / unknown".
 *  - The three invoice states pass their own sentence as the badge's `tip`:
 *    its tooltip on hover, and the description a screen reader reads after
 *    the badge's word, which it does not repeat.
 *  - The four guard badges (the Issuer line's "Missing", "Tax number needed
 *    to issue", "Address needed to issue", "No client address") pass an
 *    empty `tip`: the line beside each says what is missing, so they draw no
 *    legend at all.
 *  Invented records; an in-memory fake behind a catch-all 404. */

type Json = Record<string, any>;

const TIPS = {
  draft: 'Not issued yet, can still be changed',
  issued: 'Numbered and final',
  cancelled: 'No longer valid, its number stays used',
};

// Each of the design system's built-in legends, as a screen reader or a
// hover would meet it.
const CONSOLE_LEGEND = /archived \/ blocked|warn \/ draft|pass \/ active|fail \/ deprecated/;

interface Fake {
  invoices: Json[];
  items: Record<number, Json[]>;
  clients: Json[];
  steuernummer: string;
}

const invoice = (o: Json): Json => ({
  client_id: 1, service_date_from: '2026-07-14T00:00:00Z', service_date_to: '2026-07-20T00:00:00Z', vat_rate_bp: 1900,
  currency: 'EUR', invoice_number: null, issue_date: null, total_cents: 47000, ...o,
});
const line = (cents: number): Json => ({ id: 1, position: 1, description: 'Wandbild', quantity_milli: 1000, unit_price_cents: cents, line_total_cents: cents });

function newFake(): Fake {
  return {
    invoices: [
      invoice({ id: 100, status: 'draft' }),
      invoice({ id: 101, status: 'issued', invoice_number: '2026-001', issue_date: '2026-10-21T00:00:00Z' }),
      invoice({ id: 102, status: 'cancelled', invoice_number: '2026-002', issue_date: '2026-10-22T00:00:00Z', cancel_reason: 'Falsche Adresse', cancelled_at: '2026-10-23T09:00:00Z' }),
    ],
    items: { 100: [line(47000)], 101: [line(47000)], 102: [line(47000)] },
    clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2', email: '', paypal_email: '' }],
    steuernummer: '12/345/67890',
  };
}

const json = (route: Route, status: number, body: Json) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    if (path === '/invoicing/profile') {
      return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: fake.steuernummer, email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 3 } });
    }
    if (path === '/invoicing/clients') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/payments' || path === '/invoicing/expenses') return json(route, 200, { payments: [], expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/invoices' && req.method() === 'GET') {
      return json(route, 200, { invoices: fake.invoices.map((i) => ({ ...i, client_name: 'Galerie Nord' })) });
    }
    const m = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (m && req.method() === 'GET') {
      const inv = fake.invoices.find((i) => i.id === Number(m[1]))!;
      return json(route, 200, { invoice: inv, line_items: fake.items[inv.id] || [], payments: [], warnings: [] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${req.method()} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Invoices', level: 1 })).toBeVisible();
}

async function invoicesTab(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await expect(page.locator('[data-test="invoice-row"]')).toHaveCount(3);
}

async function noConsoleLegend(page: Page): Promise<void> {
  // The hidden descriptions are text in the DOM, so the page's markup is
  // where a screen reader would find one.
  expect(await page.content()).not.toMatch(CONSOLE_LEGEND);
}

test.describe('#12291 the Invoices app\'s badges say what the app means', () => {
  for (const width of [390, 1440]) {
    test(`at ${width}, each invoice's badge is described by the app's sentence, not the console's legend`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await open(page, newFake());
      await invoicesTab(page);
      for (const [status, tip] of Object.entries(TIPS)) {
        const badge = page.locator(`[data-test="invoice-row"][data-status="${status}"] .badge`);
        await expect(badge).toHaveCount(1);
        await expect(badge).toHaveAccessibleDescription(tip);
      }
      await noConsoleLegend(page);
    });
  }

  test('hovering a badge shows the app\'s sentence', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, newFake());
    await invoicesTab(page);
    await page.locator('[data-test="invoice-row"][data-status="draft"] .badge').hover();
    await expect(page.getByRole('tooltip')).toHaveText(TIPS.draft);
  });

  for (const status of ['issued', 'cancelled'] as const) {
    test(`the record of the ${status} invoice: its status badge is described by the app's sentence`, async ({ page }) => {
      await open(page, newFake());
      await invoicesTab(page);
      await page.locator(`[data-test="invoice-row"][data-status="${status}"]`).click();
      const badge = page.locator('[data-test="invoice-status"]');
      await expect(badge).toBeVisible();
      await expect(badge).toHaveAccessibleDescription(TIPS[status]);
      await noConsoleLegend(page);
    });
  }

  test('the guard badges draw no legend: no tax number, and a client without an address above the limit', async ({ page }) => {
    const fake = newFake();
    fake.steuernummer = '';
    fake.clients[0].address = '';
    await open(page, fake);
    // The Issuer line's "Missing" (InvoicingView).
    const missing = page.locator('[data-test="profile-missing"]');
    await expect(missing).toBeVisible();
    await expect(missing).not.toHaveAttribute('aria-describedby', /.+/);
    await expect(missing).toHaveAccessibleDescription('');
    await invoicesTab(page);
    await page.locator('[data-test="invoice-row"][data-status="draft"]').click();
    const blocked = page.locator('.issue-blocked .badge');
    await expect(blocked).toHaveCount(2);
    await expect(blocked.nth(0)).toHaveText('Tax number needed to issue');
    await expect(blocked.nth(1)).toHaveText('Address needed to issue');
    for (const b of await blocked.all()) {
      await expect(b).not.toHaveAttribute('aria-describedby', /.+/);
      await expect(b).toHaveAccessibleDescription('');
    }
    // Hovered, a guard badge shows no tooltip.
    await blocked.nth(0).hover();
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await noConsoleLegend(page);
  });

  test('"No client address" below the limit draws no legend', async ({ page }) => {
    const fake = newFake();
    fake.clients[0].address = '';
    fake.invoices[0].total_cents = 10000;
    fake.items[100] = [line(10000)];
    await open(page, fake);
    await invoicesTab(page);
    await page.locator('[data-test="invoice-row"][data-status="draft"]').click();
    const badge = page.locator('[data-test="draft-no-address"][data-level="neutral"] .badge');
    await expect(badge).toHaveText('No client address');
    await expect(badge).not.toHaveAttribute('aria-describedby', /.+/);
    await expect(badge).toHaveAccessibleDescription('');
    await noConsoleLegend(page);
  });
});
