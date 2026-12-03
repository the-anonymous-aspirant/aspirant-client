import { test, expect, type Page, type Route } from '@playwright/test';
import { seedAdminSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * UX walk AA4 (system_3 #11006): with its service unreachable, the voice
 * commander showed four raw "[object Object]" lines (the API's structured
 * `{code, message}` error joined into a sentence without `.message`), kept
 * Start Recording and Process Now offered into a dead service, and buried
 * Process Now inside the Filters card where on a phone it reads as an apply
 * button.
 *
 * Fixed shape: one line at the top, in words, with a retry, when the service
 * does not answer; no raw object or transport string ever reaches the page;
 * Start Recording is held back and says so; Process Transcriptions names what
 * it does and lives in the Messages card.
 *
 * UX walk AA-2 (system_3 #12878): the four "Not loaded" cards kept their
 * controls (Process Transcriptions, the Filters card) on offer into the dead
 * service. Now a card whose read never answered is not drawn, the banner's
 * sentence already names it, and Process Transcriptions is held back with its
 * reason while the messages or tasks read goes unanswered. A card that had
 * loaded keeps its data through a failed re-read and says so, and Try again is
 * busy while it re-reads (design conventions §3.188).
 */

const gatewayError = (route: Route) =>
  route.fulfill({
    status: 502,
    contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'bad_gateway', message: 'bad gateway' } }),
  });

const ok = (body: unknown) => (route: Route) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const MESSAGES = { items: [{ id: 1, status: 'completed', transcription: 'buy milk', created_at: '2026-08-01T00:00:00Z' }] };
const TASKS = { items: [{ id: 1, title: 'buy milk', status: 'open', priority: 'low', label: null, due_date: null, created_at: '2026-08-01T00:00:00Z' }], total: 1 };
const NOTES = { items: [{ id: 1, content: 'a note', created_at: '2026-08-01T00:00:00Z' }], total_pages: 1 };
const VOCABULARY = { grammar: 'COMMAND <op> <table>', operations: ['create'], priorities: ['low'] };

type Answer = 'ok' | 502;

type State = { messages: Answer; tasks: Answer; notes: Answer; vocabulary: Answer; gate: Promise<void> | null };

async function open(page: Page, answers: { messages?: Answer; tasks?: Answer; notes?: Answer; vocabulary?: Answer }) {
  // Flip a field to change what the next read of that section gets; set
  // `gate` to hold every answer until it resolves.
  const state: State = { messages: 'ok', tasks: 'ok', notes: 'ok', vocabulary: 'ok', gate: null, ...answers };
  const answer = (key: 'messages' | 'tasks' | 'notes' | 'vocabulary', body: unknown) => async (route: Route) => {
    if (state.gate) await state.gate;
    return state[key] === 'ok' ? ok(body)(route) : gatewayError(route);
  };
  await page.route(/\/api\//, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"not stubbed"}}' }));
  await page.route(/\/api\/voice-messages$/, answer('messages', MESSAGES));
  await page.route(/\/api\/commander\/tasks/, answer('tasks', TASKS));
  await page.route(/\/api\/commander\/notes/, answer('notes', NOTES));
  await page.route(/\/api\/commander\/vocabulary/, answer('vocabulary', VOCABULARY));
  await seedAdminSession(page);
  await page.goto('/admin/voice-commander');
  await dismissMobileSidebarIfPresent(page);
  return state;
}

const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const theme of ['light', 'dark'] as const) {
  for (const width of [390, 1440]) {
    test(`service fully down: one banner, no card that needs the service, no raw object (${theme}, ${width}px)`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await open(page, { messages: 502, tasks: 502, notes: 502, vocabulary: 502 });

      const banner = page.locator('[data-test="service-banner"]');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('The voice commander service is not responding.');
      await expect(banner.getByRole('button', { name: 'Try again' })).toBeVisible();
      // First screen: the banner answers "is my recording in trouble?" with no scroll.
      const box = (await banner.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);

      // The cards collapse into the banner's sentence: none is drawn, so none
      // of their controls is on offer.
      for (const card of ['messages-card', 'filter-card', 'tasks-card', 'notes-card', 'vocabulary-card']) {
        await expect(page.locator(`[data-test="${card}"]`), card).toHaveCount(0);
      }
      await expect(page.getByText('Not loaded')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Process Transcriptions' })).toHaveCount(0);

      await expect(page.getByText('[object Object]')).toHaveCount(0);
      await expect(page.getByText('undefined', { exact: false })).toHaveCount(0);

      // Start Recording is held back, not silently offered into a dead service.
      const startButton = page.getByRole('button', { name: 'Start Recording' });
      await expect(startButton).toBeDisabled();
      await expect(page.locator('.record-destination')).toContainText('held back');

      expect(await noSideways(page)).toBeLessThanOrEqual(0);
    });
  }
}

test('only vocabulary down: the banner names it, the other three cards show their data', async ({ page }) => {
  await open(page, { vocabulary: 502 });

  const banner = page.locator('[data-test="service-banner"]');
  await expect(banner).toContainText('Vocabulary could not be read — the voice commander service is not responding.');
  await expect(banner.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.locator('[data-test="vocabulary-card"]')).toHaveCount(0);

  await expect(page.locator('.messages-table')).toBeVisible();
  await expect(page.locator('.tasks-table')).toBeVisible();
  await expect(page.locator('.notes-list')).toBeVisible();

  // Recording is unaffected: the messages read (what recording depends on) is fine.
  await expect(page.getByRole('button', { name: 'Start Recording' })).toBeEnabled();
  await expect(page.locator('.record-destination')).toContainText('go to the voice commander');

  // Processing posts /api/commander/process and reports on the Tasks card,
  // so it waits only on messages and tasks (design c82133 on #12878).
  await expect(page.locator('[data-test="process-transcriptions"]')).toBeEnabled();
  await expect(page.locator('[data-test="process-held-back"]')).toHaveCount(0);
});

test('only tasks down: the Tasks card and the Filters card that filters it are not drawn', async ({ page }) => {
  await open(page, { tasks: 502 });

  await expect(page.locator('[data-test="service-banner"]')).toContainText('Tasks could not be read — the voice commander service is not responding.');
  await expect(page.locator('[data-test="tasks-card"]')).toHaveCount(0);
  await expect(page.locator('[data-test="filter-card"]')).toHaveCount(0);
  await expect(page.locator('.messages-table')).toBeVisible();
  await expect(page.locator('.notes-list')).toBeVisible();
  await expect(page.locator('[data-test="process-transcriptions"]')).toBeDisabled();
  await expect(page.locator('[data-test="process-held-back"]')).toHaveText('Processing is held back until the voice commander responds.');
});

test('only messages down: Recording and Processing are both held back', async ({ page }) => {
  await open(page, { messages: 502 });
  await expect(page.locator('[data-test="service-banner"]')).toContainText('Messages could not be read — the voice commander service is not responding.');
  await expect(page.locator('[data-test="messages-card"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start Recording' })).toBeDisabled();
  await expect(page.locator('[data-test="process-transcriptions"]')).toHaveCount(0);
  await expect(page.locator('.tasks-table')).toBeVisible();
});

// §3.188 Decision 2 (design c82133 on #12878): a card that had loaded keeps
// its data through a failed re-read, says so on the card, and the banner names it.
test('a loaded card whose re-read fails keeps its data, says so, and is named in the banner', async ({ page }) => {
  const state = await open(page, {});
  await expect(page.locator('.tasks-table')).toContainText('buy milk');
  state.tasks = 502;
  const status = page.getByRole('combobox', { name: 'Status' }).first();
  await status.click();
  const listbox = page.getByRole('listbox').first();
  await expect(listbox).toBeVisible();
  await listbox.getByRole('option', { name: 'Open', exact: true }).first().click();

  await expect(page.locator('[data-test="service-banner"]')).toContainText('Tasks could not be read — the voice commander service is not responding.');
  await expect(page.locator('[data-test="tasks-card"]')).toBeVisible();
  await expect(page.locator('[data-test="tasks-stale"]')).toHaveText('Tasks could not be refreshed.');
  await expect(page.locator('.tasks-table')).toContainText('buy milk');
  await expect(page.locator('[data-test="filter-card"]')).toBeVisible();
  await expect(page.locator('[data-test="process-transcriptions"]')).toBeDisabled();

  state.tasks = 'ok';
  await page.locator('[data-test="service-banner-retry"]').click();
  await expect(page.locator('[data-test="service-banner"]')).toHaveCount(0);
  await expect(page.locator('[data-test="tasks-stale"]')).toHaveCount(0);
  await expect(page.locator('[data-test="process-transcriptions"]')).toBeEnabled();
});

// §3.188 Decision 1: Try again is busy while its re-reads are in flight, and a
// read that fails again keeps its name in the banner.
test('Try again reads "Trying again…" and is disabled while it re-reads; a read that fails again stays named', async ({ page }) => {
  const state = await open(page, { tasks: 502, notes: 502 });
  const banner = page.locator('[data-test="service-banner"]');
  await expect(banner).toContainText('Tasks and notes could not be read');
  let release!: () => void;
  state.gate = new Promise<void>((r) => { release = r; });
  state.tasks = 'ok';
  await page.locator('[data-test="service-banner-retry"]').click();
  const retry = page.locator('[data-test="service-banner-retry"]');
  await expect(retry).toHaveText('Trying again…');
  await expect(retry).toBeDisabled();
  await expect(banner).toContainText('Tasks and notes could not be read');
  release();
  state.gate = null;
  await expect(retry).toHaveText('Try again');
  await expect(retry).toBeEnabled();
  await expect(banner).toContainText('Notes could not be read — the voice commander service is not responding.');
  await expect(page.locator('[data-test="tasks-card"]')).toBeVisible();
});

test('Try again re-reads every section, and the banner clears once they answer', async ({ page }) => {
  const state = await open(page, { messages: 502, vocabulary: 502 });
  await expect(page.locator('[data-test="service-banner"]')).toBeVisible();
  state.messages = 'ok';
  state.vocabulary = 'ok';
  await page.locator('[data-test="service-banner-retry"]').click();
  await expect(page.locator('[data-test="service-banner"]')).toHaveCount(0);
  await expect(page.locator('.messages-table')).toBeVisible();
  await expect(page.getByText('COMMAND <op> <table>')).toBeVisible();
});

// system_3 #13104: the 390 case above draws no Tasks table, so a table wider
// than its card went unseen. The page scrolled sideways (452px) and the row's
// actions sat past the card's right edge. Here full task rows are drawn: a long
// title, a label, a due date.
const FULL_TASKS = {
  items: [
    {
      id: 7, title: 'Call the plumber about the kitchen sink before the weekend', status: 'in_progress',
      priority: 'medium', label: 'household', due_date: '2026-12-05T00:00:00Z', created_at: '2026-12-01T09:30:00Z',
      description: 'The trap under the sink drips.',
    },
    { id: 8, title: 'buy milk', status: 'closed', priority: 'low', label: null, due_date: null, created_at: '2026-12-01T10:00:00Z' },
  ],
  total: 2,
};

for (const theme of ['light', 'dark'] as const) {
  test(`task rows at 390: no sideways scroll, every row action inside the card (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(/\/api\//, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"not stubbed"}}' }));
    await page.route(/\/api\/voice-messages$/, ok(MESSAGES));
    await page.route(/\/api\/commander\/tasks/, ok(FULL_TASKS));
    await page.route(/\/api\/commander\/notes/, ok(NOTES));
    await page.route(/\/api\/commander\/vocabulary/, ok(VOCABULARY));
    await seedAdminSession(page);
    await page.goto('/admin/voice-commander');
    await dismissMobileSidebarIfPresent(page);

    const card = page.locator('[data-test="tasks-card"]');
    const row = card.locator('.task-row').first();
    await expect(row).toContainText('Call the plumber');
    expect(await noSideways(page)).toBeLessThanOrEqual(0);

    const cardBox = (await card.boundingBox())!;
    const buttons = card.locator('.actions-cell').getByRole('button');
    await expect(buttons).toHaveCount(4); // close + delete, reopen + delete
    for (const button of await buttons.all()) {
      const label = await button.getAttribute('aria-label');
      const box = (await button.boundingBox())!;
      expect(box.x, `${label}: left edge`).toBeGreaterThanOrEqual(cardBox.x);
      expect(box.x + box.width, `${label}: right edge`).toBeLessThanOrEqual(cardBox.x + cardBox.width);
    }

    // The narrow layout keeps what the row says: status, priority, label and
    // the due date are on screen, and the row still opens its detail.
    for (const text of ['in progress', 'medium', 'household']) {
      await expect(row.getByText(text, { exact: true }), text).toBeVisible();
    }
    await row.locator('.title-cell').click();
    await expect(card.locator('.detail-row')).toContainText('The trap under the sink drips.');
    expect(await noSideways(page)).toBeLessThanOrEqual(0);
  });
}

test('every read answers: no banner, every card drawn, nothing held back', async ({ page }) => {
  await open(page, {});
  await expect(page.locator('[data-test="service-banner"]')).toHaveCount(0);
  for (const card of ['messages-card', 'filter-card', 'tasks-card', 'notes-card', 'vocabulary-card']) {
    await expect(page.locator(`[data-test="${card}"]`), card).toBeVisible();
  }
  await expect(page.locator('[data-test="process-transcriptions"]')).toBeEnabled();
  await expect(page.locator('[data-test="process-held-back"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start Recording' })).toBeEnabled();
  await expect(page.locator('.record-destination')).toContainText('go to the voice commander');
});
