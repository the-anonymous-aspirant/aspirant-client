import { test, expect, type Page, type Route, type CDPSession } from '@playwright/test';
import { seedTrustedSessionAs } from './helpers/mockBackend';

/**
 * system_3 #13562 (design c85472, c85498 and c85515, on c84997 and §3.122
 * P8): a tap anywhere inside a draft line's Description control focuses
 * Description, and never saves or removes the line's device suggestion
 * through the "Save as a suggestion" / "Remove from this device's
 * suggestions" toggle under it.
 *
 * Chromium's tap adjustment hands a tap to a clickable target near it, even
 * when the point hit-tests to the input. With the toggle 4px below the
 * control, taps in the control's bottom rows clicked it and wrote
 * `localStorage['invoicing.lineCategories']`. The toggle now sits
 * --space-md (16px) below the control, and --space-md or more from every
 * other field's control or label, so it reads as its own Description's.
 *
 * The sweeps guard against a regression. They do not prove the bound: under
 * emulation the reach stops between 8 and 12px (c85512), below the 32 DIP
 * area Chromium's source allows, and a real finger on a real phone is
 * unmeasured.
 */

type Json = Record<string, any>;
const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const PROFILE = { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: false, invoice_number_prefix: '2026', next_invoice_number: 1 };
const PAYMENTS = [
  { id: 10, kind: 'incoming', transaction_id: 'TX1', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: '', note: 'Wandbild Juli', category: 'paid_work', client_id: 1 },
  { id: 11, kind: 'incoming', transaction_id: 'TX2', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', gross_cents: 12000, sender_name: 'Galerie Nord', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: 1 },
];
const STORE = 'invoicing.lineCategories';
const SPACE_MD = 16;
// The draft's line grid at 4px, 2px or more inside the control, in its bottom 10px.
const STEP = 4;
const INSET = 2;
const EDGE = 10;
const TAP_GAP = 450;

async function openDraft(page: Page): Promise<void> {
  const invoices: Json[] = [];
  let items: Json[] = [];
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: PROFILE });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2', email: '', paypal_email: '' }] });
    if (path === '/invoicing/payments' && method === 'GET') return json(route, 200, { payments: PAYMENTS });
    if (path === '/invoicing/paypal-rows' && method === 'GET') return json(route, 200, { rows: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/validation') return json(route, 200, { violations: [], warnings: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: invoices.map((i) => ({ ...i, client_name: 'Galerie Nord' })) });
    if (path === '/invoicing/invoices' && method === 'POST') {
      const total = PAYMENTS.reduce((s, p) => s + p.gross_cents, 0);
      const inv = { id: 100, status: 'draft', client_id: 1, service_date_from: '2026-07-14T00:00:00Z', service_date_to: '2026-07-20T00:00:00Z', vat_rate_bp: 1900, currency: 'EUR', invoice_number: null, issue_date: null, total_cents: total };
      invoices.push(inv);
      items = PAYMENTS.map((p, i) => ({ id: i + 1, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents }));
      return json(route, 201, { invoice: inv, line_items: items, payments: PAYMENTS, warnings: [] });
    }
    if (path === '/invoicing/invoices/100' && method === 'GET') return json(route, 200, { invoice: invoices[0], line_items: items, payments: PAYMENTS, warnings: [] });
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  if (await page.locator('.mobile-overlay').isVisible().catch(() => false)) {
    await page.locator('.mobile-menu-toggle').tap();
    await page.locator('.mobile-overlay').waitFor({ state: 'hidden', timeout: 5_000 });
  }
  await expect(page.locator('[data-test="payments-panel"]')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select TX1' }).tap();
  await page.getByRole('checkbox', { name: 'Select TX2' }).tap();
  await page.locator('[data-test="create-invoice"]').tap();
  await expect(page.locator('[data-test="invoice-editor"][data-status="draft"]')).toBeVisible();
  // Recording only: was the last tap's click on the toggle?
  await page.evaluate(() => {
    const w = window as any;
    w.__toggleClicks = 0;
    document.addEventListener(
      'click',
      (e) => {
        if ((e.target as Element).closest('[data-test="line-desc-save"], [data-test="line-desc-remove"]')) w.__toggleClicks += 1;
      },
      { capture: true, passive: true },
    );
  });
}

const description = (page: Page, n: number) => page.getByRole('combobox', { name: `Description, line ${n}` });

type Box = { left: number; top: number; right: number; bottom: number };
type Near = { what: string; d: number; below: boolean };

// Line n's drawn Description control, its toggle, and every other field's
// drawn control or label in the draft's dialog within 40px of the toggle.
const layout = (page: Page, n: number) =>
  description(page, n).evaluate((input) => {
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const own = input.closest('.field__control') as Element;
    const cell = input.closest('.line__desc') as Element;
    const btn = cell.querySelector('[data-test="line-desc-save"], [data-test="line-desc-remove"]') as Element;
    const dialog = btn.closest('[role=dialog], .modal') ?? document.body;
    const b = box(btn);
    const near: Near[] = [];
    for (const el of Array.from(dialog.querySelectorAll('.field__control, .field__label, label'))) {
      if (el === own || own.contains(el) || el.contains(btn) || btn.contains(el)) continue;
      // Description's own label sits above its own control, never below the toggle.
      if (cell.contains(el) && el.getBoundingClientRect().bottom <= box(own).top) continue;
      const r = box(el);
      if (r.right - r.left === 0 || r.bottom - r.top === 0) continue;
      const dx = Math.max(r.left - b.right, b.left - r.right, 0);
      const dy = Math.max(r.top - b.bottom, b.top - r.bottom, 0);
      const d = Math.hypot(dx, dy);
      if (d > 40) continue;
      const name = (el as HTMLElement).innerText?.trim().replace(/\s+/g, ' ') || el.querySelector('input')?.getAttribute('aria-label') || el.className;
      near.push({ what: String(name).slice(0, 40), d: +d.toFixed(1), below: r.top >= b.bottom - 0.5 });
    }
    return { control: box(own), toggle: b, near };
  });

const store = (page: Page) => page.evaluate((k) => window.localStorage.getItem(k), STORE);

type Tapper = (x: number, y: number) => Promise<void>;
function cdpTap(cdp: CDPSession, radius: number): Tapper {
  return async (x, y) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, radiusX: radius, radiusY: radius, force: 1, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
}

let lastTap = 0;
// One tap, from a blurred start, and whether it reached the toggle.
async function tapAt(page: Page, tap: Tapper, x: number, y: number) {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    (window as any).__toggleClicks = 0;
  });
  const since = Date.now() - lastTap;
  if (since < TAP_GAP) await page.waitForTimeout(TAP_GAP - since);
  const before = await store(page);
  await tap(x, y);
  lastTap = Date.now();
  await page.waitForTimeout(300);
  const clicks = await page.evaluate(() => (window as any).__toggleClicks as number);
  return { clicks, changed: before !== (await store(page)) };
}

// Taps on the toggle's centre click it and write the store: the sweep below can see a hit.
async function positiveControl(page: Page, tap: Tapper) {
  await description(page, 1).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  for (let i = 0; i < 2; i++) {
    const t = (await layout(page, 1)).toggle;
    const r = await tapAt(page, tap, (t.left + t.right) / 2, (t.top + t.bottom) / 2);
    expect(r, 'a tap on the toggle reaches it').toEqual({ clicks: 1, changed: true });
  }
}

// The control's bottom EDGE px rows of line 1, on the 4px grid.
async function bottomRows(page: Page, tap: Tapper) {
  await description(page, 1).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const c0 = (await layout(page, 1)).control;
  const w = c0.right - c0.left;
  const h = c0.bottom - c0.top;
  const reached: string[] = [];
  let n = 0;
  for (let dy = INSET; dy <= h - INSET; dy += STEP) {
    if (h - dy > EDGE) continue;
    for (let dx = INSET; dx <= w - INSET; dx += STEP) {
      const c = (await layout(page, 1)).control;
      const r = await tapAt(page, tap, c.left + dx, c.top + dy);
      n++;
      if (r.clicks || r.changed) reached.push(`(${dx},${dy}) clicks ${r.clicks}, store changed ${r.changed}`);
    }
  }
  expect(n, 'taps in the bottom rows').toBeGreaterThan(100);
  expect(reached, 'taps inside Description that reached the toggle').toEqual([]);
}

async function spacing(page: Page) {
  for (const n of [1, 2]) {
    await description(page, n).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const l = await layout(page, n);
    const gap = l.toggle.top - l.control.bottom;
    expect(Math.abs(gap - SPACE_MD), `line ${n}: the toggle sits --space-md below Description (${gap}px)`).toBeLessThanOrEqual(0.5);
    const close = l.near.filter((x) => x.d < SPACE_MD - 0.5);
    expect(close, `line ${n}: nothing else within --space-md of the toggle`).toEqual([]);
    const below = l.near.filter((x) => x.below).map((x) => x.d);
    if (below.length) expect(gap, `line ${n}: the toggle is no farther from its Description than from what is below it`).toBeLessThanOrEqual(Math.min(...below) + 0.5);
  }
}

test.describe('#13562 at 390 with touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test.skip(({ browserName }) => browserName !== 'chromium', 'tap adjustment and CDP touch are Chromium');

  test('the toggle sits --space-md from its Description and from everything else', async ({ page }) => {
    await openDraft(page);
    await spacing(page);
  });

  test('a finger-sized tap (CDP radius 16) in the control\'s bottom rows never reaches the toggle', async ({ page }) => {
    test.setTimeout(600_000);
    await openDraft(page);
    const tap = cdpTap(await page.context().newCDPSession(page), 16);
    await positiveControl(page, tap);
    await bottomRows(page, tap);
  });

  test('Playwright\'s own tap in the control\'s bottom rows never reaches the toggle', async ({ page }) => {
    test.setTimeout(600_000);
    await openDraft(page);
    const tap: Tapper = (x, y) => page.touchscreen.tap(x, y);
    await positiveControl(page, tap);
    await bottomRows(page, tap);
  });
});

test.describe('#13562 at 1440 with a mouse', () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true, isMobile: false });
  test.skip(({ browserName }) => browserName !== 'chromium', 'the layout read is engine-neutral; one engine is enough');

  test('the toggle sits --space-md from its Description and from everything else', async ({ page }) => {
    await openDraft(page);
    await spacing(page);
  });

  test('a click in the control\'s bottom rows never reaches the toggle', async ({ page }) => {
    test.setTimeout(600_000);
    await openDraft(page);
    const click: Tapper = (x, y) => page.mouse.click(x, y);
    await positiveControl(page, click);
    await bottomRows(page, click);
  });
});
