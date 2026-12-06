import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs } from './helpers/mockBackend';

// A "?" beside a field's label, pressed with a finger at 390 (system_3 #13532,
// the client half of #12310; design acks c84400, c84418 and the plan's on
// #13532). For every mark on the Issuer profile and on a draft invoice:
//
//   the reach  every tap on a 4px grid within 22px of the mark's centre, and
//              not on or inside the box of the field the mark explains,
//              opens that mark's hint;
//   the field  every tap 2px or more inside that field's box focuses the
//              field and opens no hint (a tap on its exact border is a tie
//              neither side asserts);
//   the hold   a tap on the centre leaves the hint open 1 s later, with
//              focus on the mark.
//
// Each field is found by its own locator (its data-test, or its accessible
// name where it has none), never as "the nearest control": behind the draft
// modal the page has controls of its own.
//
// Two exceptions, pinned:
// - #12310 Q2 (a): on the draft, the Client mark is the modal's first field
//   and `header.modal__header` stacks over the top of its hit area. The 14
//   taps at 14 and 18px above its centre land on the header. They must not
//   focus the field.
// - #13541 (design c85122): a date field's input now fills the bordered
//   control drawn around it, so the field taps cover the whole drawn control.
//   On Chromium, the top row of those taps under a date mark is a tie:
//   Chromium's tap adjustment hands a tap on that row to the mark just above,
//   though the point hit-tests to the input. The tie is pinned by place (the
//   first 4px row 2px or more inside the control's top) and by exact count for
//   each date mark and engine; every other mark expects none, and any other
//   miss fails. The DS spec (date-input-strip.cases.js) draws the same
//   boundary. A real finger is unverified.
//
// Taps only. A Playwright `.click()` leaves its mouse on the page, and after a
// later tap Chromium sends that mouse back to where it was left, firing a
// mouseleave a phone never would (c84416 on #12310). Escape is never pressed
// between taps: it closes the profile dialog. A blur resets a hint.
//
// It runs on mobile-safari too. Playwright's WebKit is not iOS Safari, and a
// real phone is unverified.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type Json = Record<string, any>;
const PROFILE = { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 };
const PAYMENTS = [
  { id: 10, kind: 'incoming', transaction_id: 'TX1', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: '', note: 'Wandbild Juli', category: 'paid_work', client_id: 1 },
  { id: 11, kind: 'incoming', transaction_id: 'TX2', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', gross_cents: 12000, sender_name: 'Galerie Nord', sender_email: '', note: 'Portrait', category: 'paid_work', client_id: 1 },
];
const json = (route: Route, status: number, body: Json) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function openApp(page: Page): Promise<void> {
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
}

async function openProfile(page: Page): Promise<Locator> {
  await openApp(page);
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Edit profile' }).tap();
  await expect(dialog.locator('[data-asp-label-hint]').first()).toBeVisible();
  return dialog;
}

async function openDraft(page: Page): Promise<Locator> {
  await openApp(page);
  await page.getByRole('checkbox', { name: 'Select TX1' }).tap();
  await page.getByRole('checkbox', { name: 'Select TX2' }).tap();
  await page.locator('[data-test="create-invoice"]').tap();
  const editor = page.locator('[data-test="invoice-editor"][data-status="draft"]');
  await expect(editor.locator('[data-asp-label-hint]').first()).toBeVisible();
  return editor;
}

const STEP = 4;
const steps = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / STEP) + 1 }, (_, i) => from + STEP * i);
const DX = steps(-22, 22);
const DY = steps(-26, 34);
const REACH = 22;
// #13541's top-row tie on Chromium (c85122), measured against the DS fix: two
// taps under each date mark, on the grid's first row inside the control's top.
const TIE_FROM = 2;
const TIE_TO = 2;
const INSET = 2;

interface Tap { dx: number; dy: number }
interface Read { hints: string[]; fieldFocused: boolean; active: string }

// What a tap left behind: which hints are open, and whether focus is on the
// mark's field.
async function read(field: Locator): Promise<Read> {
  return field.evaluate((f) => {
    const hints = Array.from(document.querySelectorAll('[data-asp-label-hint][aria-expanded="true"]')).map((h) => h.getAttribute('aria-label') || '?');
    const a = document.activeElement as HTMLElement | null;
    const dt = a?.getAttribute('data-test');
    return {
      hints,
      fieldFocused: a === f,
      active: a ? `${a.tagName.toLowerCase()}${dt ? '[' + dt + ']' : ''}${a.id ? '#' + a.id : ''}` : '',
    };
  });
}

async function reset(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await expect(page.locator('[data-asp-label-hint][aria-expanded="true"]')).toHaveCount(0);
}

interface Mark {
  surface: 'profile' | 'draft';
  index: number;
  name: string;
  field: (scope: Locator) => Locator;
  band?: Tap[];
  // #13541's tie (c85122): field taps in the drawn control's top row that
  // open this mark's hint, by engine. Absent means none.
  topTie?: { chromium: number; webkit: number };
}

const byTest = (id: string) => (scope: Locator) => scope.locator(`[data-test="${id}"]`);
const byName = (name: string) => (scope: Locator) => scope.getByLabel(name, { exact: true });

// The Client band (#12310 Q2 (a)): within the reach, the taps at 14 and 18px
// above the centre, where the modal's header lies over the hit area.
const CLIENT_BAND: Tap[] = DX.flatMap((dx) => [-18, -14].map((dy) => ({ dx, dy }))).filter((t) => Math.hypot(t.dx, t.dy) <= REACH);

const MARKS: Mark[] = [
  { surface: 'profile', index: 0, name: 'More about Steuernummer (Tax number)', field: byName('Steuernummer (Tax number)') },
  { surface: 'profile', index: 1, name: 'More about Invoice number prefix', field: byTest('profile-prefix') },
  { surface: 'profile', index: 2, name: 'More about Next invoice number', field: byTest('profile-next-number') },
  { surface: 'draft', index: 0, name: 'More about Client', field: byTest('draft-client'), band: CLIENT_BAND },
  { surface: 'draft', index: 1, name: 'More about Service date (from)', field: byTest('draft-from'), topTie: { chromium: TIE_FROM, webkit: 0 } },
  { surface: 'draft', index: 2, name: 'More about Service until (optional)', field: byTest('draft-to'), topTie: { chromium: TIE_TO, webkit: 0 } },
  { surface: 'draft', index: 3, name: 'More about Description', field: byName('Description, line 1') },
  { surface: 'draft', index: 4, name: 'More about Unit price (€)', field: byName('Unit price, line 1') },
  { surface: 'draft', index: 5, name: 'More about Description', field: byName('Description, line 2') },
  { surface: 'draft', index: 6, name: 'More about Unit price (€)', field: byName('Unit price, line 2') },
];

// A mark added or removed fails here, not silently untapped.
for (const surface of ['profile', 'draft'] as const) {
  test(`the ${surface} carries exactly the marks this spec taps, in order`, async ({ page }) => {
    const scope = surface === 'profile' ? await openProfile(page) : await openDraft(page);
    const names = await scope.locator('[data-asp-label-hint]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    expect(names).toEqual(MARKS.filter((m) => m.surface === surface).map((m) => m.name));
  });
}

for (const m of MARKS) {
  test(`${m.surface}, mark ${m.index} (${m.name}): the reach opens it, the field takes focus, and a tap holds it open`, async ({ page, browserName }) => {
    test.setTimeout(10 * 60_000);
    const scope = m.surface === 'profile' ? await openProfile(page) : await openDraft(page);
    const mark = scope.locator('[data-asp-label-hint]').nth(m.index);
    await expect(mark).toHaveAttribute('aria-label', m.name);
    await mark.scrollIntoViewIfNeeded();
    // Its field too: a mark scrolled just inside the modal body's bottom edge
    // leaves the field under the footer, where every field tap lands on the
    // footer (#13562).
    await m.field(scope).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    const box = (await mark.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const fieldEl = m.field(scope);
    await expect(fieldEl).toHaveCount(1);
    // Two boxes: the field's own element, and the bordered control drawn
    // around it (the same box when the element fills its control).
    type Box = { l: number; r: number; t: number; b: number };
    const rel = (b: { x: number; y: number; width: number; height: number }): Box => ({ l: b.x - cx, r: b.x + b.width - cx, t: b.y - cy, b: b.y + b.height - cy });
    const field = rel((await fieldEl.boundingBox())!);
    const drawn = rel(
      await fieldEl.evaluate((el) => {
        const r = (el.closest('.field__control') || el).getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }),
    );
    const within = (box: Box, t: Tap, inset: number) => t.dx >= box.l + inset && t.dx <= box.r - inset && t.dy >= box.t + inset && t.dy <= box.b - inset;

    const tap = async (t: Tap) => {
      await reset(page);
      await page.touchscreen.tap(cx + t.dx, cy + t.dy);
      await page.waitForTimeout(120);
      return read(fieldEl);
    };
    const isBand = (t: Tap) => !!m.band?.some((b) => b.dx === t.dx && b.dy === t.dy);
    const misses: string[] = [];

    // The reach: within 22px of the centre, off the field's box.
    const grid = DX.flatMap((dx) => DY.map((dy) => ({ dx, dy })));
    const reach = grid.filter((t) => Math.hypot(t.dx, t.dy) <= REACH && !within(drawn, t, 0) && !within(field, t, 0));
    for (const t of reach) {
      const r = await tap(t);
      if (isBand(t)) {
        if (r.fieldFocused) misses.push(`band (${t.dx},${t.dy}): focused the field`);
      } else if (!r.hints.includes(m.name)) {
        misses.push(`reach (${t.dx},${t.dy}): hints [${r.hints.join(', ')}], focus ${r.active}`);
      }
    }

    // The field: every grid point 2px or more inside the drawn control
    // (#13541). A strip of the control the element does not fill shows here
    // as misses.
    const inside = grid.filter((t) => within(drawn, t, INSET));
    expect(inside.length, 'grid points inside the field').toBeGreaterThan(0);
    const engine = browserName === 'webkit' ? 'webkit' : 'chromium';
    const topRow = (t: Tap) => t.dy < drawn.t + INSET + STEP;
    const tie: string[] = [];
    for (const t of inside) {
      const r = await tap(t);
      if (r.fieldFocused && !r.hints.length) continue;
      const point = `(${t.dx},${t.dy}), ${(t.dy - drawn.t).toFixed(1)}px below the control's top: hints [${r.hints.join(', ')}], focus ${r.active}`;
      if (m.topTie && topRow(t) && !r.fieldFocused && r.hints.length === 1 && r.hints[0] === m.name) tie.push(point);
      else misses.push(`field ${point}`);
    }
    expect.soft(tie.length, `the top-row tie on ${engine} (#13541): ${tie.join('; ')}`).toBe(m.topTie?.[engine] ?? 0);

    expect(misses, `${reach.length} reach taps and ${inside.length} field taps`).toEqual([]);

    // The hold: a tap on the centre, read 1 s later.
    await reset(page);
    await page.touchscreen.tap(cx, cy);
    await page.waitForTimeout(1000);
    await expect(mark).toHaveAttribute('aria-expanded', 'true');
    await expect(mark).toBeFocused();
  });
}
