import { test, expect, type Page, type Route } from '@playwright/test';
import {
  seedAdminSession,
  dismissMobileSidebarIfPresent,
  installBrowserFlowsMocks,
  seedBrowserFlows,
  seedBrowserFlowRuns,
} from './helpers/mockBackend';

/** system_3 #13101, design_conventions §3.188: when Browser Flows' service is
 *  down (no answer, or 500 and above), one banner says so with Try again, and
 *  "Check System Health" stays under it. A refusal (4xx) is not an outage. A
 *  failed Start or Cancel is answered on its own row, and the grid stays. The
 *  API is mocked per test with page.route(). */

const FLOWS = [
  { id: 'flow-a', name: 'berlinstartupjobs.com', enabled: true, created_at: '2026-07-01T09:00:00Z' },
  { id: 'flow-b', name: 'jobs.smashing.de', enabled: true, created_at: '2026-07-02T09:00:00Z' },
];
const RUNS = [
  { id: 'run-a1', flow_id: 'flow-a', started_at: '2026-07-02T12:00:00Z', completed_at: '2026-07-02T12:05:00Z', status: 'success', output_rows_count: 42 },
  { id: 'run-a2', flow_id: 'flow-a', started_at: '2026-07-03T09:00:00Z', completed_at: null, status: 'running', output_rows_count: 0 },
  { id: 'run-b1', flow_id: 'flow-b', started_at: '2026-07-02T14:00:00Z', completed_at: '2026-07-02T14:03:00Z', status: 'blocked', output_rows_count: 0 },
];

const DOWN = 'The browser flows service is not responding.';

type Answer = 'up' | 'abort' | number;

/** Put the flows list (GET /api/browser-flows) behind a switch. `up` passes
 *  to the seeded mock; `abort` is no answer at all; a number is that status.
 *  `hold` parks the next request until `release()` is called. */
async function switchFlowsList(page: Page) {
  const state: { answer: Answer; held: Array<() => void>; hold: boolean } = {
    answer: 'up',
    held: [],
    hold: false,
  };
  await page.route(/\/api\/browser-flows(\?.*)?$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    if (state.hold) {
      await new Promise<void>((resolve) => state.held.push(resolve));
    }
    if (state.answer === 'up') {
      await route.fallback();
    } else if (state.answer === 'abort') {
      await route.abort('connectionrefused');
    } else {
      await route.fulfill({
        status: state.answer,
        contentType: 'application/json',
        body: JSON.stringify({ error: { message: `status ${state.answer}` } }),
      });
    }
  });
  return {
    set(answer: Answer) {
      state.answer = answer;
    },
    hold() {
      state.hold = true;
    },
    release() {
      state.hold = false;
      state.held.splice(0).forEach((resolve) => resolve());
    },
  };
}

async function open(page: Page): Promise<void> {
  await page.goto('/admin/browser-flows');
  await dismissMobileSidebarIfPresent(page);
}

const banner = (page: Page) => page.locator('[data-test="browser-flows-error"]');
const tryAgain = (page: Page) => page.locator('[data-test="browser-flows-try-again"]');
const matrix = (page: Page) => page.locator('[data-test="browser-flows-matrix"]');

test.describe('/admin/browser-flows — Try again and errors at their place (#13101)', () => {
  test.beforeEach(async ({ page }) => {
    await seedAdminSession(page);
    await page.route(/\/api\//, async (route: Route) => {
      await route.fulfill({ status: 204, body: '' });
    });
    await installBrowserFlowsMocks(page);
    seedBrowserFlows(FLOWS);
    seedBrowserFlowRuns(RUNS);
  });

  test('down, then Try again with the service back: the grid, instructions and legend draw', async ({ page }) => {
    const flows = await switchFlowsList(page);
    flows.set(503);
    await open(page);

    await expect(banner(page)).toHaveAttribute('role', 'alert');
    await expect(banner(page)).toHaveClass(/status-banner/);
    await expect(banner(page)).toHaveClass(/degraded/);
    await expect(banner(page)).toContainText(DOWN);
    await expect(tryAgain(page)).toHaveText('Try again');
    await expect(tryAgain(page)).toBeEnabled();
    // The outage's other next step stays under the banner, unchanged.
    const next = page.locator('[data-test="browser-flows-error-next"]');
    await expect(next).toHaveAttribute('href', '/admin/system-health');
    await expect(page.locator('.load-error-next')).toContainText(
      'Check System Health to see whether the service needs starting.',
    );
    // The card that never loaded leaves with its instructions and legend.
    await expect(matrix(page)).toHaveCount(0);
    await expect(page.locator('.meta')).toHaveCount(0);
    await expect(page.locator('[data-test="browser-flows-legend"]')).toHaveCount(0);

    // The service comes back. While the read runs, the button is busy and the
    // banner stays.
    flows.set('up');
    flows.hold();
    await tryAgain(page).click();
    await expect(tryAgain(page)).toHaveText('Trying again…');
    await expect(tryAgain(page)).toBeDisabled();
    await expect(banner(page)).toBeVisible();
    flows.release();

    await expect(banner(page)).toHaveCount(0);
    await expect(page.locator('[data-test="browser-flows-error-next"]')).toHaveCount(0);
    await expect(matrix(page)).toBeVisible();
    await expect(page.locator('[data-test="flow-row-flow-a"] .cell-success')).toHaveCount(1);
    await expect(page.locator('.meta')).toBeVisible();
    await expect(page.locator('[data-test="browser-flows-legend"]')).toBeVisible();
  });

  test('Try again while still down keeps the banner, with the button usable again', async ({ page }) => {
    const flows = await switchFlowsList(page);
    flows.set('abort'); // no answer at all is down too
    await open(page);
    await expect(banner(page)).toContainText(DOWN);

    let reads = 0;
    page.on('request', (req) => {
      if (req.method() === 'GET' && /\/api\/browser-flows$/.test(new URL(req.url()).pathname)) reads += 1;
    });
    await tryAgain(page).click();
    await expect.poll(() => reads).toBe(1);
    await expect(tryAgain(page)).toHaveText('Try again');
    await expect(tryAgain(page)).toBeEnabled();
    await expect(banner(page)).toContainText(DOWN);
    await expect(matrix(page)).toHaveCount(0);
  });

  test('only the runs read is down: the banner names the runs', async ({ page }) => {
    await page.route(/\/api\/browser-flows\/flow-b\/runs(\?.*)?$/, async (route: Route) => {
      await route.fulfill({ status: 502, contentType: 'application/json', body: '{}' });
    });
    await open(page);
    await expect(banner(page)).toContainText(
      'Runs could not be read — the browser flows service is not responding.',
    );
    await expect(matrix(page)).toHaveCount(0);
  });

  test('a refusal (4xx) shows its error line, with no banner and no Try again', async ({ page }) => {
    const flows = await switchFlowsList(page);
    flows.set(403);
    await open(page);
    const refused = page.locator('[data-test="browser-flows-refused"]');
    await expect(refused).toHaveText('status 403');
    await expect(banner(page)).toHaveCount(0);
    await expect(tryAgain(page)).toHaveCount(0);
    await expect(page.locator('[data-test="browser-flows-error-next"]')).toHaveCount(0);
    await expect(matrix(page)).toHaveCount(0);
  });

  test('a 500 on Start leaves the grid drawn, with the error at the flow’s row', async ({ page }) => {
    let fail = true;
    await page.route(/\/api\/browser-flows\/flow-a\/run$/, async (route: Route) => {
      if (fail) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: { message: 'Driver could not start the run' } }),
        });
        return;
      }
      await route.fallback();
    });
    await open(page);
    await expect(matrix(page)).toBeVisible();

    await page.locator('[data-test="trigger-flow-a"]').click();
    const rowError = page.locator('[data-test="flow-row-flow-a"] [data-test="row-error-flow-a"]');
    await expect(rowError).toHaveText('Driver could not start the run');
    await expect(rowError).toHaveAttribute('role', 'alert');
    // The grid stays, the other row is untouched, and no banner rises: a
    // failed write is answered at its control (§3.188 Decision 5).
    await expect(matrix(page)).toBeVisible();
    await expect(page.locator('[data-test="flow-row-flow-a"] .cell-success')).toHaveCount(1);
    await expect(page.locator('[data-test="row-error-flow-b"]')).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    await expect(page.locator('[data-test="trigger-flow-a"]')).toBeEnabled();

    // The row's next Start that works clears its error and re-reads.
    fail = false;
    await page.locator('[data-test="trigger-flow-a"]').click();
    await expect(rowError).toHaveCount(0);
    await expect(page.locator('[data-test="flow-row-flow-a"] .cell-running')).toHaveCount(2);
  });

  test('a 500 on Cancel is answered on its row too', async ({ page }) => {
    await page.route(/\/api\/browser-flows\/flow-a\/runs\/run-a2\/cancel$/, async (route: Route) => {
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    });
    await open(page);
    await page.locator('[data-test="cancel-flow-a"]').click();
    await expect(page.locator('[data-test="row-error-flow-a"]')).toHaveText('Could not cancel run');
    await expect(matrix(page)).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('a drawn grid whose re-read fails keeps its runs and holds Start and Cancel back', async ({ page }) => {
    const flows = await switchFlowsList(page);
    await open(page);
    await expect(matrix(page)).toBeVisible();

    // Start works, but the read after it finds the service down.
    flows.set(503);
    await page.locator('[data-test="trigger-flow-b"]').click();

    await expect(banner(page)).toContainText(DOWN);
    await expect(matrix(page)).toBeVisible();
    await expect(page.locator('[data-test="flow-row-flow-a"] .cell-success')).toHaveCount(1);
    await expect(page.locator('[data-test="browser-flows-stale"]')).toHaveText(
      'Could not be refreshed. Start and Cancel are held back until the browser flows service responds.',
    );
    await expect(page.locator('[data-test="trigger-flow-a"]')).toBeDisabled();
    await expect(page.locator('[data-test="trigger-flow-b"]')).toBeDisabled();
    await expect(page.locator('[data-test="cancel-flow-a"]')).toBeDisabled();
    await expect(page.locator('.meta')).toBeVisible();
    await expect(page.locator('[data-test="browser-flows-legend"]')).toBeVisible();

    // A held button's tooltip gives its reason, not its "go" text (design
    // c83768 on system_3 #13101).
    const tip = page.locator('.asp-tooltip');
    await page.locator('[data-test="trigger-flow-a"]').locator('xpath=..').hover();
    await expect(tip).toHaveText('Start is held back until the browser flows service responds.');
    await page.locator('[data-test="cancel-flow-a"]').locator('xpath=..').hover();
    await expect(tip).toHaveText('Cancel is held back until the browser flows service responds.');
    await page.mouse.move(0, 0);

    flows.set('up');
    await tryAgain(page).click();
    await expect(banner(page)).toHaveCount(0);
    await expect(page.locator('[data-test="browser-flows-stale"]')).toHaveCount(0);
    await expect(page.locator('[data-test="trigger-flow-a"]')).toBeEnabled();
    await expect(page.locator('[data-test="cancel-flow-a"]')).toBeEnabled();
    await expect(page.locator('[data-test="flow-row-flow-b"] .cell-running')).toHaveCount(1);
  });
});
