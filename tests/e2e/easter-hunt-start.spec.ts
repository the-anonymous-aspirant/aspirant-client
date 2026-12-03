import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import { seedAdminSession, seedTrustedSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * Starting a hunt asks when it ends (system_3 #11313; design ack on that
 * task). Between hunts an admin starts the next hunt with an end time, and a
 * reset on a running hunt asks for one too: the server's own default end is in
 * the past, so a start without a time opened a hunt that was already over.
 * Every /api call is answered here. The browser runs in Europe/Berlin, so the
 * offset sent and the zone named are known.
 */

test.use({ timezoneId: 'Europe/Berlin' });

type Json = Record<string, unknown> | null;
const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const runningUntil = (lockAt: string) => ({
  game_id: 1,
  seed: 42,
  lock_at: lockAt,
  is_locked: false,
  board: { width: 128, height: 128, revealed: [], eggs: [{ egg_id: 0, color: '#FF6B6B', squares: 20, revealed: 0, completed: false, completed_by: null }] },
  scores: [],
});

interface Fake {
  state: Json; // null = between hunts (404)
  resets: Array<Record<string, unknown>>;
  refuse?: string;
}

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\/games\/easter-hunt\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/state')) return fake.state ? json(route, 200, { data: fake.state }) : json(route, 404, { error: { code: 'not_found', message: 'no active game' } });
    if (path.endsWith('/cooldown')) return json(route, 200, { data: { clicks_remaining: 3, next_refill_seconds: 60, next_refill_at: '2099-01-01T00:00:00Z' } });
    if (path.endsWith('/admin/reset') && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      fake.resets.push(body);
      if (fake.refuse) return json(route, 400, { error: { code: 'bad_request', message: fake.refuse } });
      fake.state = runningUntil(new Date(String(body.lock_at)).toISOString());
      return json(route, 200, { data: { game_id: 2, lock_at: body.lock_at } });
    }
    return json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } });
  });
}

async function open(page: Page, fake: Fake, role: 'admin' | 'member' = 'admin'): Promise<void> {
  await mock(page, fake);
  if (role === 'admin') await seedAdminSession(page);
  else await seedTrustedSession(page);
  await page.goto('/games/easter-hunt');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('h1', { hasText: 'Easter Egg Hunt' })).toBeVisible();
}

// A local "YYYY-MM-DDTHH:MM" some days from now, in the page's own clock.
const localIn = (page: Page, days: number) =>
  page.evaluate((d) => {
    const t = new Date(Date.now() + d * 86400000);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T18:00`;
  }, days);

// The line a field's input names with aria-describedby: its hint, or its
// error while it has one.
async function describedBy(page: Page, input: Locator): Promise<Locator> {
  const id = await input.getAttribute('aria-describedby');
  expect(id, 'the input names its line').toBeTruthy();
  return page.locator(`[id="${id}"]`);
}

test.describe('#11313 an admin starts the next hunt with its end time', () => {
  test('between hunts: no time leaves Start disabled with its line; the zone is named', async ({ page }) => {
    await open(page, { state: null, resets: [] });
    const form = page.locator('[data-test="hunt-start-form"]');
    // The page's own line leads the form; the form adds no heading of its own
    // (system_3 #12881).
    await expect(page.locator('[data-test="hunt-idle"] h2')).toHaveText('No hunt is running. Start one:');
    await expect(form.getByRole('heading')).toHaveCount(0);
    await expect(form.getByLabel('Ends at')).toHaveValue('');
    await expect(form.locator('[data-test="hunt-end-submit"]')).toHaveText('Start the hunt');
    await expect(form.locator('[data-test="hunt-end-submit"]')).toBeDisabled();
    await expect(form.locator('[data-test="hunt-ends-needed"]')).toHaveText('Choose when the hunt ends.');
    // The zone is in the field's label, so it is part of the input's name,
    // and the hint is empty (system_3 #12811, design ack c82300).
    await expect(form.getByLabel('Ends at (Europe/Berlin time)', { exact: true })).toHaveCount(1);
    await expect(form.getByLabel('Ends at (Europe/Berlin time)', { exact: true })).not.toHaveAttribute('aria-describedby', /.+/);
  });

  test('a past time is refused at the press and nothing is sent', async ({ page }) => {
    const fake: Fake = { state: null, resets: [] };
    await open(page, fake);
    const form = page.locator('[data-test="hunt-start-form"]');
    await form.getByLabel('Ends at').fill('2020-04-05T18:00');
    await form.locator('[data-test="hunt-end-submit"]').click();
    // The refusal is the field's error (§3.184 Decision 4): the input names
    // it and is marked invalid.
    // Invalid first, so the id read next is the error's, not the hint's.
    const field = form.getByLabel('Ends at');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(await describedBy(page, field)).toHaveText('Choose a time after now.');
    expect(fake.resets).toEqual([]);
  });

  test('a future time starts the hunt with that end, sent with the browser\'s offset, and the board counts to it', async ({ page }) => {
    const fake: Fake = { state: null, resets: [] };
    await open(page, fake);
    const value = await localIn(page, 3);
    const form = page.locator('[data-test="hunt-start-form"]');
    await form.getByLabel('Ends at').fill(value);
    await form.locator('[data-test="hunt-end-submit"]').click();
    await expect.poll(() => fake.resets.length).toBe(1);
    // Europe/Berlin in November and March is +01:00; in summer +02:00.
    expect(String(fake.resets[0].lock_at)).toMatch(new RegExp(`^${value}:00\\+0[12]:00$`));
    await expect(page.locator('[data-test="hunt-time-left"]')).toHaveText(/^[23]d \d+h remaining$/);
    await expect(page.locator('[data-test="hunt-start-form"]')).toHaveCount(0);
  });

  test('a refusal from the server is said under the button', async ({ page }) => {
    const fake: Fake = { state: null, resets: [], refuse: 'Invalid lock_at format, use RFC3339' };
    await open(page, fake);
    const form = page.locator('[data-test="hunt-start-form"]');
    await form.getByLabel('Ends at').fill(await localIn(page, 2));
    await form.locator('[data-test="hunt-end-submit"]').click();
    await expect(form.locator('[data-test="hunt-end-failure"]')).toHaveText('The hunt was not started: Invalid lock_at format, use RFC3339');
    await expect(form).toBeVisible();
  });

  test('a member sees the idle page with no start control', async ({ page }) => {
    await open(page, { state: null, resets: [] }, 'member');
    await expect(page.locator('[data-test="hunt-idle"]')).toBeVisible();
    await expect(page.locator('[data-test="hunt-start-form"]')).toHaveCount(0);
  });
});

/** UX walk AG-1 (system_3 #12881): the admin, who opens each hunt, is told to
 *  start one, never to ask whoever sent the link; a member keeps the player's
 *  words; and the page's own tabs head it, above the status line and the form. */
test.describe('#12881 between hunts the page speaks to its reader, under its tabs', () => {
  for (const width of [390, 1440]) {
    test(`at ${width}px the admin leads with "Start one:" and the form, with no player copy`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await open(page, { state: null, resets: [] });
      const idle = page.locator('[data-test="hunt-idle"]');
      await expect(idle.locator('h2')).toHaveText('No hunt is running. Start one:');
      await expect(idle).not.toContainText('ask the person who sent you the link');
      await expect(idle).not.toContainText('An admin opens each hunt');
      await expect(idle.locator('[data-test="hunt-start-form"]')).toBeVisible();
      // The form follows the line directly.
      const next = await idle.locator('h2').evaluate((h) => h.nextElementSibling?.getAttribute('data-test'));
      expect(next).toBe('hunt-start-form');
    });

    test(`at ${width}px a member reads the player's words and no form`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await open(page, { state: null, resets: [] }, 'member');
      const idle = page.locator('[data-test="hunt-idle"]');
      await expect(idle.locator('h2')).toHaveText('No hunt is running right now.');
      await expect(idle).toContainText('ask the person who sent you the link');
      await expect(page.locator('[data-test="hunt-start-form"]')).toHaveCount(0);
    });

    for (const role of ['admin', 'member'] as const) {
      test(`at ${width}px (${role}) the Rules and Game tabs sit directly under the title`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await open(page, { state: null, resets: [] }, role);
        const title = await page.locator('h1', { hasText: 'Easter Egg Hunt' }).boundingBox();
        const tabs = await page.getByRole('tablist', { name: 'Easter hunt views' }).boundingBox();
        const idle = await page.locator('[data-test="hunt-idle"]').boundingBox();
        expect(tabs!.y).toBeGreaterThan(title!.y + title!.height - 1);
        expect(tabs!.y + tabs!.height).toBeLessThanOrEqual(idle!.y);
        // The tabs are on the first screen, high on it.
        expect(tabs!.y + tabs!.height).toBeLessThan(width === 390 ? 422 : 450);
      });
    }

    test(`at ${width}px a running hunt's time left sits under the tabs too`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const lockAt = new Date(Date.now() + 3 * 86400000).toISOString();
      await open(page, { state: runningUntil(lockAt), resets: [] }, 'member');
      const tabs = await page.getByRole('tablist', { name: 'Easter hunt views' }).boundingBox();
      // The time left, not the header's tagline, which is also an h2.page-subtitle (#12885).
      const left = await page.locator('[data-test="hunt-time-left"]').boundingBox();
      expect(tabs!.y + tabs!.height).toBeLessThanOrEqual(left!.y);
    });
  }
});

test.describe('#11313 a reset on a running hunt asks for the new end time', () => {
  async function openGame(page: Page, fake: Fake, role: 'admin' | 'member' = 'admin') {
    await open(page, fake, role);
    await page.getByRole('tab', { name: 'Game' }).click();
  }

  test('Reset Game opens the field, the warning and "Delete scores and start"; Cancel sends nothing; no browser dialog', async ({ page }) => {
    const fake: Fake = { state: runningUntil('2099-01-01T00:00:00Z'), resets: [] };
    let dialogs = 0;
    page.on('dialog', (d) => { dialogs += 1; void d.dismiss(); });
    await openGame(page, fake);
    await page.locator('[data-test="hunt-reset-open"]').click();
    const form = page.locator('[data-test="hunt-reset-form"]');
    await expect(form.getByRole('heading', { name: 'Start a new hunt' })).toBeVisible();
    await expect(form.locator('[data-test="hunt-end-warning"]')).toHaveText('This deletes all clicks and scores.');
    await expect(form.locator('[data-test="hunt-end-submit"]')).toHaveText('Delete scores and start');
    await expect(form.locator('[data-test="hunt-end-submit"]')).toBeDisabled();
    await form.locator('[data-test="hunt-end-cancel"]').click();
    await expect(form).toHaveCount(0);
    await expect(page.locator('[data-test="hunt-reset-open"]')).toBeVisible();
    expect(fake.resets).toEqual([]);
    expect(dialogs).toBe(0);
  });

  test('a reset with a future time sends it, with the offset, and the board counts to it', async ({ page }) => {
    const fake: Fake = { state: runningUntil('2099-01-01T00:00:00Z'), resets: [] };
    await openGame(page, fake);
    await page.locator('[data-test="hunt-reset-open"]').click();
    const form = page.locator('[data-test="hunt-reset-form"]');
    const value = await localIn(page, 1);
    await form.getByLabel('Ends at').fill(value);
    await form.locator('[data-test="hunt-end-submit"]').click();
    await expect.poll(() => fake.resets.length).toBe(1);
    expect(String(fake.resets[0].lock_at)).toMatch(new RegExp(`^${value}:00\\+0[12]:00$`));
    await expect(page.locator('[data-test="hunt-time-left"]')).toHaveText(/remaining$/);
    await expect(form).toHaveCount(0);
  });

  test('a member sees no reset', async ({ page }) => {
    await openGame(page, { state: runningUntil('2099-01-01T00:00:00Z'), resets: [] }, 'member');
    await expect(page.locator('[data-test="hunt-reset-open"]')).toHaveCount(0);
  });
});

/** system_3 #12811: "Ends at" is the design system's date field. Its box is
 *  34px on the page and on the game's dark card, the label names the input,
 *  and the input takes the theme's color-scheme, so the browser's calendar
 *  button follows the theme. Enter in the field presses the form's button. */
test.describe('#12811 "Ends at" is the shared date field', () => {
  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`its shape at ${width}px, ${theme} theme, between hunts and on the reset card`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        const found: string[] = [];
        const read = async (where: string, form: Locator) => {
          const input = form.getByLabel('Ends at (Europe/Berlin time)', { exact: true });
          await expect(input).toHaveCount(1);
          const got = await input.evaluate((el) => ({
            tag: el.tagName,
            type: (el as HTMLInputElement).type,
            box: (el.closest('.field__control') as HTMLElement | null)?.getBoundingClientRect().height ?? -1,
            scheme: getComputedStyle(el).colorScheme,
          }));
          if (got.tag !== 'INPUT' || got.type !== 'datetime-local') found.push(`${where}: the label names ${got.tag} ${got.type}`);
          if (got.box !== 34) found.push(`${where}: the box is ${got.box}px`);
          if ((got.scheme === 'dark') !== (theme === 'dark')) found.push(`${where}: color-scheme ${got.scheme}`);
          // One start-aligned column under a centred heading (design ack
          // c82269): the field's line, the button and the form's own lines
          // share the field's start edge.
          const edges = await form.evaluate((el) => {
            const x = (q: string) => (el.querySelector(q) as HTMLElement | null)?.getBoundingClientRect().left ?? null;
            const align = (q: string) => {
              const n = el.querySelector(q);
              return n ? getComputedStyle(n).textAlign : null;
            };
            return {
              control: x('.field__control'),
              button: x('[data-test="hunt-end-submit"]'),
              heading: align('h3'),
              lines: ['.field__message', '[data-test="hunt-ends-needed"]', '[data-test="hunt-end-warning"]'].map(align).filter((a) => a !== null),
            };
          });
          if (edges.control === null || edges.button === null || Math.abs(edges.control - edges.button) > 1) found.push(`${where}: the button starts at ${edges.button}, the field at ${edges.control}`);
          // Between hunts the form has no heading of its own: the page's
          // "Start one:" line leads it (system_3 #12881). A heading, where
          // there is one, is centred.
          if (edges.heading !== null && edges.heading !== 'center') found.push(`${where}: the heading is ${edges.heading}`);
          for (const a of edges.lines) if (a !== 'start') found.push(`${where}: a line is ${a}`);
        };

        const fake: Fake = { state: null, resets: [] };
        await open(page, fake);
        await read('between hunts', page.locator('[data-test="hunt-start-form"]'));
        await expect(page.locator('[data-test="hunt-start-form"] h3')).toHaveCount(0);

        fake.state = runningUntil('2099-01-01T00:00:00Z');
        await page.reload();
        await dismissMobileSidebarIfPresent(page);
        await page.getByRole('tab', { name: 'Game' }).click();
        await page.locator('[data-test="hunt-reset-open"]').click();
        await read('on the reset card', page.locator('[data-test="hunt-reset-form"]'));

        expect(found).toEqual([]);
      });
    }
  }

  test('Enter on a past time shows the field\'s refusal and sends nothing', async ({ page }) => {
    const fake: Fake = { state: null, resets: [] };
    await open(page, fake);
    const form = page.locator('[data-test="hunt-start-form"]');
    const field = form.getByLabel('Ends at (Europe/Berlin time)', { exact: true });
    await field.fill('2020-04-05T18:00');
    await field.press('Enter');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(await describedBy(page, field)).toHaveText('Choose a time after now.');
    expect(fake.resets).toEqual([]);
  });
});
