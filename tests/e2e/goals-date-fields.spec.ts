import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/** system_3 #12811: Goals' six date fields are the design system's
 *  AspDateInput (§3.184).
 *  - Shape: each box is 34px, each label names its input, and the input takes
 *    the theme's color-scheme. The labels are new for the node panel's and the
 *    Add Node dialog's dates (a bare <label> beside the field before, tied to
 *    nothing) and for the timeline's custom range (no label at all before).
 *  - The node panel shows a saved date. The server sends planned dates as
 *    timestamps ("2026-08-01T00:00:00Z", a Go time.Time), which a date field
 *    refuses, so on main the panel showed every saved date as empty.
 *  - The node panel saves on change, with the same payload as before.
 *  - Add Node still posts the dates it posted.
 *  - The custom range: Apply still waits for both dates; a field's Clear
 *    empties it and Apply waits again.
 *  Every call is answered here; a catch-all /api/ → 404 is registered first,
 *  so nothing reaches a server. */

type Req = { method: string; path: string; body: string };

const NODE = {
  id: 7,
  name: 'Ship the convergence',
  type: 'goal',
  description: 'body text',
  completed_at: null,
  parent_id: null,
  // The server's own shape (server/handlers/goals_nodes.go: *time.Time).
  planned_start: '2026-08-01T00:00:00Z',
  planned_end: '2026-09-15T00:00:00Z',
  color: '#ffb300',
};

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function openCanvas(page: Page, requests: Req[] = [], nodeOverride: Record<string, unknown> = {}): Promise<void> {
  await seedTrustedSession(page);
  await page.route(/\/api\//, (route) => json(route, 404, { error: 'not stubbed' }));
  await page.route(/\/api\/goals\//, (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    requests.push({ method, path, body: req.postData() || '' });
    if (path === '/goals/trees') return json(route, 200, [{ id: 1, name: 'Tree', updated_at: '2026-08-01T10:00:00Z' }]);
    if (/^\/goals\/trees\/\d+\/nodes\/\d+\/comments/.test(path)) return json(route, 200, []);
    if (/^\/goals\/trees\/\d+\/nodes$/.test(path) && method === 'GET') return json(route, 200, [{ ...NODE, ...nodeOverride }]);
    if (/^\/goals\/trees\/\d+\/nodes$/.test(path) && method === 'POST') return json(route, 201, { ...NODE, id: 8, name: 'New one' });
    if (/^\/goals\/trees\/\d+\/nodes\/\d+$/.test(path) && method === 'PATCH') return json(route, 200, NODE);
    return json(route, 404, { error: 'not stubbed' });
  });
  await page.goto('/member/shared/goals/1');
  await dismissMobileSidebarIfPresent(page);
}

async function openPanel(page: Page) {
  await page.locator('.vue-flow__node, .node-card, [data-id]').first().click();
  const panel = page.locator('.panel');
  await expect(panel).toBeVisible();
  return panel;
}

async function openAddNode(page: Page) {
  await page.getByRole('button', { name: '+ Add Node' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Node' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openCustomRange(page: Page): Promise<void> {
  await page.getByRole('combobox', { name: 'Period' }).click();
  await page.getByRole('listbox').first().getByRole('option', { name: 'Custom', exact: true }).click();
  await expect(page.getByLabel('From', { exact: true })).toBeVisible();
}

/** Reads each labelled field's shape into `found`, which the caller asserts once. */
async function readShape(scope: Page | ReturnType<Page['locator']>, labels: string[], theme: 'light' | 'dark', found: string[]): Promise<void> {
  for (const label of labels) {
    const input = scope.getByLabel(label, { exact: true });
    const n = await input.count();
    if (n !== 1) {
      found.push(`${label}: ${n} elements`);
      continue;
    }
    const got = await input.evaluate((el) => ({
      tag: el.tagName,
      type: (el as HTMLInputElement).type,
      box: (el.closest('.field__control') as HTMLElement | null)?.getBoundingClientRect().height ?? -1,
      scheme: getComputedStyle(el).colorScheme,
    }));
    if (got.tag !== 'INPUT' || got.type !== 'date') found.push(`${label}: the label names ${got.tag} ${got.type}`);
    if (got.box !== 34) found.push(`${label}: the box is ${got.box}px`);
    if ((got.scheme === 'dark') !== (theme === 'dark')) found.push(`${label}: color-scheme ${got.scheme}`);
  }
}

test.describe('#12811 Goals\' dates are the shared date field', () => {
  // The widths are set here; the phone project would only repeat them.
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`their shape at ${width}px, ${theme} theme`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        const found: string[] = [];
        await openCanvas(page);

        const dialog = await openAddNode(page);
        await readShape(dialog, ['Planned start', 'Planned end'], theme, found);
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toHaveCount(0);

        await openCustomRange(page);
        await readShape(page.locator('.timeline-filter'), ['From', 'To'], theme, found);

        const panel = await openPanel(page);
        await readShape(panel, ['Start', 'End'], theme, found);

        expect(found).toEqual([]);
      });
    }
  }

  test('the node panel shows the dates the server sent', async ({ page }) => {
    await openCanvas(page);
    const panel = await openPanel(page);
    await expect(panel.getByLabel('Start', { exact: true })).toHaveValue('2026-08-01');
    await expect(panel.getByLabel('End', { exact: true })).toHaveValue('2026-09-15');
  });

  test('the node panel reads the UTC day whatever offset the timestamp comes in', async ({ page }) => {
    // The same instants as NODE's, written with an offset: the day must not shift.
    await openCanvas(page, [], { planned_start: '2026-08-01T02:00:00+02:00', planned_end: '2026-09-14T19:00:00-05:00' });
    const panel = await openPanel(page);
    await expect(panel.getByLabel('Start', { exact: true })).toHaveValue('2026-08-01');
    await expect(panel.getByLabel('End', { exact: true })).toHaveValue('2026-09-15');
  });

  test('the node panel saves a date on change, with the payload it sent before', async ({ page }) => {
    const requests: Req[] = [];
    await openCanvas(page, requests);
    const panel = await openPanel(page);
    const start = panel.getByLabel('Start', { exact: true });
    await start.fill('2026-08-03');
    await expect.poll(() => requests.filter((r) => r.method === 'PATCH').length).toBe(1);
    const patch = requests.find((r) => r.method === 'PATCH')!;
    expect(patch.path).toBe('/goals/trees/1/nodes/7');
    expect(JSON.parse(patch.body)).toEqual({ planned_start: '2026-08-03T00:00:00Z' });
  });

  test('Add Node posts the planned dates as before', async ({ page }) => {
    const requests: Req[] = [];
    await openCanvas(page, requests);
    const dialog = await openAddNode(page);
    await dialog.getByPlaceholder('Node name').fill('New one');
    await dialog.getByLabel('Planned start', { exact: true }).fill('2026-10-01');
    await dialog.getByLabel('Planned end', { exact: true }).fill('2026-10-31');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect.poll(() => requests.filter((r) => r.method === 'POST').length).toBe(1);
    const post = JSON.parse(requests.find((r) => r.method === 'POST')!.body);
    expect(post.planned_start).toBe('2026-10-01T00:00:00Z');
    expect(post.planned_end).toBe('2026-10-31T00:00:00Z');
  });

  test('the custom range stays inside its card at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openCanvas(page);
    await openCustomRange(page);
    const over = await page.locator('.timeline-filter').evaluate((card) => {
      const edge = card.getBoundingClientRect().right;
      return [...card.querySelectorAll('.field__control')].map((c) => Math.round(c.getBoundingClientRect().right - edge)).filter((d) => d > 0);
    });
    expect(over, 'px past the card edge').toEqual([]);
  });

  test('the custom range: Apply waits for both dates, and a Clear makes it wait again', async ({ page }) => {
    await openCanvas(page);
    await openCustomRange(page);
    const filter = page.locator('.timeline-filter');
    const apply = filter.getByRole('button', { name: 'Apply' });
    await expect(apply).toBeDisabled();
    await filter.getByLabel('From', { exact: true }).fill('2026-08-01');
    await expect(apply).toBeDisabled();
    await filter.getByLabel('To', { exact: true }).fill('2026-08-31');
    await expect(apply).toBeEnabled();
    await filter.getByRole('button', { name: 'Clear To' }).click();
    await expect(filter.getByLabel('To', { exact: true })).toHaveValue('');
    await expect(apply).toBeDisabled();
  });
});
