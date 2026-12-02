import { test, expect, type Page, type Route } from '@playwright/test';
import {
  installCommanderMocks,
  seedTrustedSession,
  seedTrustedSessionAs,
  dismissMobileSidebarIfPresent,
  PDF_UPLOAD_PAYLOAD,
} from './helpers/mockBackend';

/** system_3 #12811: Personal's five date fields are the design system's
 *  AspDateInput (§3.184).
 *  - Shape: each box is 34px, each label names its input, and the input takes
 *    the theme's color-scheme. The Ludde field had no label and a hand-made
 *    44px box; Värdeutlåtande's four had a bare caption tied to nothing.
 *  - Värdeutlåtande: typing a date and a Rensa both mark the field as the
 *    operator's (markManual), as typing did before. Datum has no Rensa.
 *  - Ludde: the field still starts at "now" and the save posts its string as
 *    it posted before.
 *  Every call is answered by a fake; a catch-all /api/ → 404 is registered
 *  first, so nothing reaches a server. Every name and value is invented. */

const NOW = new Date('2026-11-14T10:00:00');
const VALUATION = ['Datavärdering', 'Fastighetsutdrag', 'Lägenhetsförteckning', 'Datum'];

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function openReview(page: Page): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await seedTrustedSession(page);
  await installCommanderMocks(page);
  await page.goto('/member/personal/valuation-statement');
  await dismissMobileSidebarIfPresent(page);
  await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
  await page.getByRole('button', { name: /Extrahera värden/ }).click();
  await expect(page.getByRole('heading', { name: /Granska och justera/ })).toBeVisible({ timeout: 15_000 });
}

async function openLudde(page: Page, posts: string[] = []): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/data_models\/ludde_feeding_times$/, (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postData() || '');
      return json(route, 200, { ok: true });
    }
    return json(route, 200, { items: [] });
  });
  await seedTrustedSessionAs(page, 'jenny');
  await page.goto('/member/personal/ludde-analytics');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('[data-test="meal-save"]')).toBeEnabled();
}

/** Reads each labelled field's shape into `found`, which the caller asserts once. */
async function readShape(page: Page, labels: string[], type: string, theme: 'light' | 'dark', found: string[]): Promise<void> {
  for (const label of labels) {
    const input = page.getByLabel(label, { exact: true });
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
    if (got.tag !== 'INPUT' || got.type !== type) found.push(`${label}: the label names ${got.tag} ${got.type}`);
    if (got.box !== 34) found.push(`${label}: the box is ${got.box}px`);
    if ((got.scheme === 'dark') !== (theme === 'dark')) found.push(`${label}: color-scheme ${got.scheme}`);
  }
}

const row = (page: Page, label: string) => page.locator('.field-row', { hasText: new RegExp(`^${label}`) });

test.describe('#12811 Personal\'s dates are the shared date field', () => {
  // The widths are set here; the phone project would only repeat them.
  test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`their shape at ${width}px, ${theme} theme`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        const found: string[] = [];

        await openReview(page);
        await readShape(page, VALUATION, 'date', theme, found);
        // Each date field ends inside its block.
        const past = await page.locator('.field-row--date').evaluateAll((rows) =>
          rows.flatMap((r) => {
            const edge = (r.closest('.field-block') as HTMLElement).getBoundingClientRect().right;
            const c = r.querySelector('.field__control') as HTMLElement;
            const d = Math.round(c.getBoundingClientRect().right - edge);
            return d > 0 ? [`${r.textContent?.trim().slice(0, 20)}: ${d}px past`] : [];
          }),
        );
        found.push(...past);

        await openLudde(page);
        await readShape(page, ['Meal time'], 'datetime-local', theme, found);

        expect(found).toEqual([]);
      });
    }
  }

  test('Värdeutlåtande: typing a date marks the field as the operator\'s', async ({ page }) => {
    await openReview(page);
    await expect(row(page, 'Datavärdering')).toHaveClass(/\bconfident\b/);
    await page.getByLabel('Datavärdering', { exact: true }).fill('2026-05-02');
    await expect(row(page, 'Datavärdering')).toHaveClass(/\bmanual\b/);
    await expect(page.getByLabel('Datavärdering', { exact: true })).toHaveValue('2026-05-02');
  });

  test('Värdeutlåtande: Rensa empties a source date and marks it as the operator\'s', async ({ page }) => {
    await openReview(page);
    const field = page.getByLabel('Lägenhetsförteckning', { exact: true });
    await expect(field).not.toHaveValue('');
    await expect(row(page, 'Lägenhetsförteckning')).toHaveClass(/\bconfident\b/);
    await page.getByRole('button', { name: 'Rensa Lägenhetsförteckning' }).click();
    await expect(field).toHaveValue('');
    await expect(field).toBeFocused();
    await expect(row(page, 'Lägenhetsförteckning')).toHaveClass(/\bmanual\b/);
  });

  test('Värdeutlåtande: Datum starts at today and has no Rensa', async ({ page }) => {
    await openReview(page);
    await expect(page.getByLabel('Datum', { exact: true })).toHaveValue('2026-11-14');
    await expect(page.getByRole('button', { name: 'Rensa Datum' })).toHaveCount(0);
    // One Rensa per Källdokument field. It is drawn but hidden while its
    // field is empty (Fastighetsutdrag here), so it is counted in the DOM.
    await expect(page.locator('[data-asp-date-clear]')).toHaveCount(3);
    await expect(page.locator('[data-asp-date-clear]')).toHaveText(['Rensa', 'Rensa', 'Rensa']);
  });

  test('Ludde: the field starts at now, and Save posts its string as before', async ({ page }) => {
    const posts: string[] = [];
    await openLudde(page, posts);
    const field = page.getByLabel('Meal time', { exact: true });
    await expect(field).toHaveValue('2026-11-14T10:00');
    await field.fill('2026-11-14T08:30');
    await page.locator('[data-test="meal-save"]').click();
    await expect.poll(() => posts.length).toBe(1);
    expect(JSON.parse(posts[0])).toEqual({ timestamp: '2026-11-14T08:30', comment: '' });
  });
});
