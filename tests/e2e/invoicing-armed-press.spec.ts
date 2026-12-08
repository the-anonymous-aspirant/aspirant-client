import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { pressTwice, pressSeries, pastDeaf, stopClock } from './helpers/armedPress';
import { ArmedPress, ARM_DEAF_MS } from '../../src/components/invoicing/armedPress.js';

/** system_3 #12313, design_conventions §3.173 Decisions 6 to 8: an armed
 *  button of the Invoices app does not answer a press that begins less than
 *  600 ms after it armed, a held key never confirms, and a change to the form
 *  or a press outside the button disarms it. The first half tests the one
 *  piece every armed button uses (armedPress.js) on its own clock; the second
 *  presses the draft's buttons twice, 120 ms apart at one point, as a double
 *  tap does. Each other armed button's own spec has the same two-press test.
 *  Fake API only: a catch-all /api/ → 404 is registered first, and every name
 *  is invented. */

const at = (ms: number, more: Record<string, unknown> = {}) => ({ timeStamp: ms, currentTarget: null, ...more });

test.describe('§3.173 Decision 6: the arming piece, on its own clock', () => {
  test('the wait is 600 ms', () => {
    expect(ARM_DEAF_MS).toBe(600);
  });

  test('a press at 120 ms and at 250 ms after arming does nothing; one at 700 ms acts', () => {
    const piece = new ArmedPress();
    piece.arm(at(1000));
    expect(piece.armed).toBe(true);
    expect(piece.answers(at(1120))).toBe(false);
    expect(piece.answers(at(1250))).toBe(false);
    expect(piece.answers(at(1599))).toBe(false);
    expect(piece.answers(at(1600))).toBe(true);
    expect(piece.answers(at(1700))).toBe(true);
  });

  test('a repeated keydown never confirms, however late', () => {
    const piece = new ArmedPress();
    piece.arm(at(1000));
    expect(piece.answers(at(5000, { repeat: true }))).toBe(false);
    expect(piece.answers(at(5000))).toBe(true);
  });

  test('a piece that is not armed answers every press; disarm puts it back', () => {
    const piece = new ArmedPress();
    expect(piece.armed).toBe(false);
    expect(piece.answers(at(1))).toBe(true);
    piece.arm(at(1000));
    piece.disarm();
    expect(piece.armed).toBe(false);
    expect(piece.answers(at(1001))).toBe(true);
  });

  test('arming again starts the wait again', () => {
    const piece = new ArmedPress();
    piece.arm(at(1000));
    piece.arm(at(2000));
    expect(piece.answers(at(2100))).toBe(false);
    expect(piece.answers(at(2600))).toBe(true);
  });
});

type Json = Record<string, any>;

interface Fake {
  invoices: Json[];
  requests: Array<{ method: string; path: string }>;
}

const PAYMENTS = [
  { id: 10, kind: 'incoming', transaction_id: 'TX1', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: 'pay@galerie.test', note: 'Wandbild Juli', category: 'paid_work', client_id: 1 },
  { id: 11, kind: 'incoming', transaction_id: 'TX2', paid_on: '2026-07-20T00:00:00Z', currency: 'EUR', gross_cents: 12000, sender_name: 'Galerie Nord', sender_email: 'pay@galerie.test', note: 'Portrait', category: 'paid_work', client_id: 1 },
];

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

function detail(inv: Json): Json {
  const items = PAYMENTS.map((p, i) => ({ id: i + 1, position: i + 1, description: p.note, quantity_milli: 1000, unit_price_cents: p.gross_cents, line_total_cents: p.gross_cents }));
  return { invoice: inv, line_items: items, payments: PAYMENTS, warnings: [] };
}

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push({ method, path });
    if (path === '/invoicing/profile') {
      return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', email: '', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    }
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2', email: '', paypal_email: '' }] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/payments') return json(route, 200, { payments: PAYMENTS });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/invoices' && method === 'GET') return json(route, 200, { invoices: fake.invoices.map((i) => ({ ...i, client_name: 'Galerie Nord' })) });
    if (path === '/invoicing/invoices' && method === 'POST') {
      const inv = { id: 100 + fake.invoices.length, status: 'draft', client_id: 1, service_date_from: '2026-07-14T00:00:00Z', service_date_to: '2026-07-20T00:00:00Z', vat_rate_bp: 1900, currency: 'EUR', invoice_number: null, issue_date: null, total_cents: 47000 };
      fake.invoices.push(inv);
      return json(route, 201, detail(inv));
    }
    const m = path.match(/^\/invoicing\/invoices\/(\d+)(\/issue|\/cancel)?$/);
    if (m) {
      const inv = fake.invoices.find((i) => i.id === Number(m[1]))!;
      if (!m[2] && method === 'GET') return json(route, 200, detail(inv));
      if (!m[2] && method === 'PUT') return json(route, 200, detail(inv));
      if (!m[2] && method === 'DELETE') {
        fake.invoices = fake.invoices.filter((i) => i.id !== inv.id);
        return route.fulfill({ status: 204, body: '' });
      }
      if (m[2] === '/issue') {
        Object.assign(inv, { status: 'issued', invoice_number: '2026-001', number: 1, issue_date: '2026-10-21T00:00:00Z' });
        return json(route, 200, detail(inv));
      }
      if (m[2] === '/cancel') {
        Object.assign(inv, { status: 'cancelled', cancelled_at: '2026-10-22T09:00:00Z' });
        return json(route, 200, detail(inv));
      }
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.getByRole('heading', { name: 'Invoices', level: 1 })).toBeVisible();
}

async function openDraft(page: Page): Promise<void> {
  await page.getByRole('checkbox', { name: 'Select TX1' }).check();
  await page.getByRole('checkbox', { name: 'Select TX2' }).check();
  await page.locator('[data-test="create-invoice"]').click();
  await expect(editor(page, 'draft')).toBeVisible();
}

const editor = (page: Page, status: string) => page.locator(`[data-test="invoice-editor"][data-status="${status}"]`);
const issueButton = (page: Page) => page.locator('[data-test="draft-issue"], [data-test="issue-confirm-button"]');
const sent = (fake: Fake, method: string, tail: RegExp) => fake.requests.filter((r) => r.method === method && tail.test(r.path));

const newFake = (): Fake => ({ invoices: [], requests: [] });

for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`§3.173 Decision 6 at ${size.width}: two presses 120 ms apart at one point`, () => {
    test.use({ viewport: size });

    test('a double tap on "Issue invoice…" arms it and issues nothing; a press after 600 ms issues', async ({ page }) => {
      const fake = newFake();
      await open(page, fake);
      await openDraft(page);

      // At 1440 the second press lands on the line that arming brings, at
      // 390 on the button: either way it sends nothing (design ack c85967).
      const before = fake.requests.length;
      const gap = await pressTwice(page, issueButton(page));
      expect(gap).toBeLessThan(ARM_DEAF_MS);
      await page.waitForTimeout(300);
      // Only the lists' reload after the draft was made may land here.
      expect(fake.requests.slice(before).filter((r) => r.method !== 'GET'), 'nothing sent by the double tap').toEqual([]);
      await expect(issueButton(page)).toHaveText('Issue now');
      await expect(page.locator('[data-test="issue-confirm"]')).toContainText('Issuing gives it number 2026-001 and today');
      // Focus stays on the button it armed (Decision 6).
      await expect(issueButton(page)).toBeFocused();

      await pastDeaf(page);
      await issueButton(page).click();
      await expect(editor(page, 'issued')).toBeVisible();
      expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(1);
    });

    test('a double tap on "Delete draft" arms it with its line and deletes nothing; a press after 600 ms deletes', async ({ page }) => {
      const fake = newFake();
      await open(page, fake);
      await openDraft(page);
      const del = page.locator('[data-test="draft-delete"]');
      await expect(del).toHaveText('Delete draft');
      await expect(page.locator('[data-test="draft-delete-effect"]')).toHaveCount(0);

      // At 390 the button moves up as its line appears, and the second press
      // lands off it: it sends nothing (design ack c85967).
      const before = fake.requests.length;
      const gap = await pressTwice(page, del);
      expect(gap).toBeLessThan(ARM_DEAF_MS);
      await page.waitForTimeout(300);
      // Only the lists' reload after the draft was made may land here.
      expect(fake.requests.slice(before).filter((r) => r.method !== 'GET'), 'nothing sent by the double tap').toEqual([]);
      await expect(del).toHaveText('Delete this draft');
      await expect(page.locator('[data-test="draft-delete-effect"]')).toHaveText("The draft's lines and wording are lost. Its payments stay and can be invoiced again.");
      await expect(page.locator('[data-test="draft-delete-effect"]')).toHaveAttribute('role', 'status');
      await expect(del).toBeFocused();

      await pastDeaf(page);
      await del.click();
      await expect(page.locator('[data-test="invoice-editor"]')).toBeHidden();
      expect(sent(fake, 'DELETE', /\/invoices\/\d+$/)).toHaveLength(1);
      // Decision 6: no "Close without saving?" after a delete.
      await expect(page.locator('[data-test="unsent-discard"]')).toHaveCount(0);
    });

    test('a double tap on "Cancel invoice (Storno)…" does not press "Cancel this invoice"', async ({ page }) => {
      const fake = newFake();
      await open(page, fake);
      await openDraft(page);
      await issueButton(page).click();
      await pastDeaf(page);
      await issueButton(page).click();
      await expect(editor(page, 'issued')).toBeVisible();

      const gap = await pressTwice(page, page.locator('[data-test="invoice-cancel"]'));
      expect(gap).toBeLessThan(ARM_DEAF_MS);
      await page.waitForTimeout(300);
      await expect(page.locator('[data-test="cancel-step"]')).toBeVisible();
      await expect(page.locator('[data-test="invoice-cancel-confirm"]')).toBeVisible();
      expect(sent(fake, 'POST', /\/cancel$/)).toHaveLength(0);
      // No refusal was drawn by the swallowed press either.
      await expect(page.locator('[data-test="cancel-reason"]')).not.toContainText('Required');
    });
  });
}

test.describe('§3.173 Decision 6: what else holds an armed button back, or disarms it', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Enter held down on "Issue invoice…" arms it and never issues; a fresh Enter after 600 ms does', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    await issueButton(page).focus();
    await page.keyboard.down('Enter');
    await expect(issueButton(page)).toHaveText('Issue now');
    // Held well past the wait: a repeated keydown clicks the focused button,
    // and neither it nor a click while the key is down is answered.
    await page.waitForTimeout(700);
    await page.keyboard.down('Enter');
    await issueButton(page).click();
    await page.waitForTimeout(200);
    expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(0);
    await expect(issueButton(page)).toHaveText('Issue now');
    await page.keyboard.up('Enter');

    await page.keyboard.press('Enter');
    await expect(editor(page, 'issued')).toBeVisible();
    expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(1);
  });

  test('under page.clock.install, presses at 120 and 250 ms do nothing and one at 700 ms issues', async ({ page }) => {
    // The fake clock fakes performance.now() and not an event's timeStamp
    // (design c85847, point 3): a wait that mixed the two would break here.
    await page.clock.install({ time: new Date('2026-08-10T10:00:00Z') });
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    const stamps = await pressSeries(page, issueButton(page), [0, 120, 250]);
    expect(stamps[2] - stamps[0]).toBeLessThan(ARM_DEAF_MS);
    await page.waitForTimeout(200);
    expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(0);
    await expect(issueButton(page)).toHaveText('Issue now');

    await pastDeaf(page);
    await issueButton(page).click();
    await expect(editor(page, 'issued')).toBeVisible();
    expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(1);
  });

  test('under page.clock.install, "Discard changes" waits from when it shows', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-08-10T10:00:00Z') });
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    await page.locator('[data-test="draft-line"] input').first().press('End');
    await page.keyboard.type('!');
    await stopClock(page);
    await page.keyboard.press('Escape');
    const discard = page.locator('[data-test="unsent-discard"]');
    await discard.click();
    await page.waitForTimeout(200);
    await expect(page.locator('[data-test="invoice-editor"]')).toBeVisible();
    await page.clock.runFor(700);
    await page.clock.resume();
    await discard.click();
    await expect(page.locator('[data-test="invoice-editor"]')).toBeHidden();
  });

  test('a press outside the armed button disarms it', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    await issueButton(page).click();
    await expect(issueButton(page)).toHaveText('Issue now');
    // After the 600 ms a press outside the button disarms it. One inside them
    // is ignored wherever it lands: the double-tap tests above press on the
    // line that the armed label brings.
    await pastDeaf(page);
    await page.locator('[data-test="draft-total"]').click();
    await expect(issueButton(page)).toHaveText('Issue invoice…');
    await expect(page.locator('[data-test="issue-confirm"]')).toHaveCount(0);

    await page.locator('[data-test="draft-delete"]').click();
    await expect(page.locator('[data-test="draft-delete"]')).toHaveText('Delete this draft');
    await pastDeaf(page);
    await page.locator('[data-test="draft-total"]').click();
    await expect(page.locator('[data-test="draft-delete"]')).toHaveText('Delete draft');
    expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(0);
    expect(sent(fake, 'DELETE', /\/invoices\/\d+$/)).toHaveLength(0);
  });

  test('a change to the form disarms it', async ({ page }) => {
    const fake = newFake();
    await open(page, fake);
    await openDraft(page);
    await issueButton(page).click();
    await expect(issueButton(page)).toHaveText('Issue now');
    await page.locator('[data-test="draft-line"] input').first().press('End');
    await page.keyboard.type('!');
    await expect(issueButton(page)).toHaveText('Issue invoice…');
    expect(sent(fake, 'POST', /\/issue$/)).toHaveLength(0);
  });
});
