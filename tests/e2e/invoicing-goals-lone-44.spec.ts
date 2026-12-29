import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSession, seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** UX walk AM:1, slice D (system_3 #15185; §3.99 as amended by #14491).
 *  "Add client" and the Goal Trees list's "+ New Tree" are each a labelled
 *  button alone in its slot, so below 640px each is a 44px touch target. At
 *  1440 each keeps its size (under 44px, at or above D12's 24px floor): that
 *  half is the control. The card doors (Book "Edit", Clients "Edit",
 *  Invoices "Open") are muted words inside a tap target that is the card or
 *  its body: that target must stay 44px or more at 390. The invoicing fake
 *  is invoicing-row-door.spec.ts's, invented records only; every other /api
 *  call is answered by a catch-all 404. */

type Json = Record<string, any>;

interface Fake {
  requests: Array<{ method: string; path: string }>;
}

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const PAYMENTS = [
  // A long payer address and a note, so the "who" cell is at its fullest.
  {
    id: 1, kind: 'incoming', entry: 'import', source: 'paypal', transaction_id: 'PP-P1', paid_on: '2026-10-14T00:00:00Z',
    created_at: '2026-10-15T09:00:00Z', currency: 'EUR', gross_cents: 120000, sender_name: 'Galerie Nord Esempio',
    sender_email: 'buchhaltung.galerie-nord@example.test', note: 'Mural, October, second instalment', category: 'paid_work',
    client_id: 1, on_invoice: false, on_issued_invoice: false, invoice: null,
  },
  {
    id: 2, kind: 'incoming', entry: 'manual', source: 'manual', method: 'bank_transfer', reference: 'RE-17',
    transaction_id: 'M-p2', paid_on: '2026-10-03T00:00:00Z', created_at: '2026-10-04T09:00:00Z', currency: 'EUR',
    gross_cents: 45000, sender_name: 'Mara Esempio', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: 1,
    on_invoice: true, on_issued_invoice: false, invoice: { id: 12, status: 'draft', invoice_number: null },
  },
];

const EXPENSES = [
  {
    id: 101, source: 'n26', entry: 'import', transaction_id: 'N26-E1', paid_on: '2026-10-20T00:00:00Z',
    created_at: '2026-10-21T09:00:00Z', currency: 'EUR', amount_cents: 123499, reference: 'Colorificio Esempio',
    note: 'Pagamento con carta', category: 'materials and supplies', client_id: null,
  },
];

const INVOICES = [
  {
    id: 7, status: 'issued', client_id: 1, client_name: 'Galerie Nord Esempio', invoice_number: '2026-014', number: 14,
    issue_date: '2026-10-21T00:00:00Z', service_date_from: '2026-10-14T00:00:00Z', service_date_to: '2026-10-14T00:00:00Z',
    vat_rate_bp: 0, total_cents: 120000, currency: 'EUR',
  },
  {
    id: 12, status: 'draft', client_id: 1, client_name: 'Galerie Nord Esempio', invoice_number: null, number: null,
    issue_date: null, service_date_from: '2026-10-03T00:00:00Z', service_date_to: '2026-10-03T00:00:00Z', vat_rate_bp: 0,
    total_cents: 45000, currency: 'EUR',
  },
];

const client = (over: Json) => ({
  address: '', email: '', paypal_email: '', notes: '', phone: '', instagram_url: '', telegram_url: '',
  created_at: '2026-07-01T08:00:00Z', updated_at: '2026-07-01T08:00:00Z', ...over,
});

const CLIENTS = [
  client({
    id: 1, name: 'Galerie Nord Esempio', address: 'Nordweg 2\n13353 Berlin', email: 'info@galerie.example.test',
    paypal_email: 'pay@galerie.example.test', phone: '+49 30 1234567', instagram_url: 'https://www.instagram.com/galerie.nord/',
    notes: 'Pays within a week.',
  }),
  // A look-alike pair, so the card carries a review flag with its own button.
  client({ id: 2, name: 'Renée Fittizio' }),
  client({ id: 3, name: 'Renee Carla Fittizio' }),
];

async function mock(page: Page): Promise<Fake> {
  const fake: Fake = { requests: [] };
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path });
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', phone: '', instagram_url: '', telegram_url: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 15 } });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: CLIENTS });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: PAYMENTS });
    if (path === '/invoicing/expenses' && method === 'GET') return json(route, 200, { expenses: EXPENSES });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: ['materials and supplies', 'travel', 'other'].map((name, i) => ({ id: i + 1, name, counts_as: name, created_at: '2026-01-01T00:00:00Z' })) });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'everything', changed: false, income: ['paid_work', 'gift', 'loan', 'refund', 'other', 'uncategorised'], expense_all: true, expense: [] }, presets: [{ id: 'everything', name: 'Everything', builtin: true, income: ['paid_work', 'gift', 'loan', 'refund', 'other', 'uncategorised'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: INVOICES });
    const inv = path.match(/^\/invoicing\/invoices\/(\d+)$/);
    if (inv && method === 'GET') {
      const invoice = INVOICES.find((i) => i.id === Number(inv[1]))!;
      return json(route, 200, { invoice, client_name: invoice.client_name, line_items: [{ id: 1, position: 1, description: 'Mural', quantity_milli: 1000, unit_price_cents: invoice.total_cents, line_total_cents: invoice.total_cents }], payments: [], warnings: [] });
    }
    // No receipt is attached: the dialog opens on its empty state.
    if (/^\/invoicing\/expenses\/\d+\/receipt$/.test(path)) return json(route, 404, { error: { code: 'not_found', message: 'No receipt is attached' } });
    if (/^\/invoicing\/clients\/\d+\/stats$/.test(path)) return json(route, 200, { stats: { invoice_count: 0, payment_count: 0, totals: [] } });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  return fake;
}

async function openInvoicing(page: Page, tab?: 'Invoices' | 'Book' | 'Clients'): Promise<Fake> {
  const fake = await mock(page);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  if (tab) await page.getByRole('tab', { name: tab, exact: true }).click();
  return fake;
}


const TREES = [
  { id: 1, name: 'Tree A', updated_at: '2026-07-01T09:00:00Z' },
  { id: 2, name: 'Tree B', updated_at: '2026-07-02T09:00:00Z' },
];

async function openGoals(page: Page): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await seedTrustedSession(page);
  await page.route(/\/api\/goals\/trees$/, (route) => json(route, 200, TREES as unknown as Json));
  await page.goto('/member/shared/goals');
  await dismissMobileSidebarIfPresent(page);
}

type Case = { name: string; open: (page: Page) => Promise<void>; button: string };

const CASES: Case[] = [
  {
    name: 'Clients: Add client',
    open: async (page) => {
      await openInvoicing(page, 'Clients');
    },
    button: '[data-test="client-add"]',
  },
  {
    name: 'Goal Trees: + New Tree',
    open: openGoals,
    button: '.goals-card .card-header button',
  },
];

for (const width of [390, 1440] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`AM:1 D at ${width} ${theme}`, () => {
      test.skip(({ isMobile }) => isMobile, 'widths set by this spec');
      for (const c of CASES) {
        test(c.name, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          await c.open(page);
          const button = page.locator(c.button);
          await expect(button).toBeVisible();
          const box = (await button.boundingBox())!;
          if (width === 390) {
            expect(box.height, `${c.name} at 390`).toBeGreaterThanOrEqual(44);
          } else {
            expect(box.height, `${c.name} at 1440`).toBeLessThan(44);
            expect(box.height, `${c.name} at 1440`).toBeGreaterThanOrEqual(24);
          }
        });
      }
    });
  }
}

// The door word is ink; its tap target is what a thumb meets. On the Book it
// is the card's body button, on Invoices the card button, on Clients the card
// itself, whose tap handler opens Edit client anywhere outside its controls.
test.describe('AM:1 D the card doors tap a 44px target at 390', () => {
  test.skip(({ isMobile }) => isMobile, 'width set by this spec');
  for (const [tab, target] of [
    ['Book', 'button.card-body'],
    ['Invoices', 'button.invoice-card'],
    ['Clients', 'li.client-card--tap'],
  ] as const) {
    test(`${tab}: every door's tap target is at least 44px tall`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openInvoicing(page, tab);
      const doors = page.locator('[data-test="card-door"]:visible');
      await expect(doors.first()).toBeVisible();
      const heights = await doors.evaluateAll(
        (els, sel) => els.map((d) => d.closest(sel)?.getBoundingClientRect().height ?? 0),
        target,
      );
      expect(heights.length).toBeGreaterThan(0);
      for (const h of heights) expect(h, `${tab} door target`).toBeGreaterThanOrEqual(44);
    });
  }
});
