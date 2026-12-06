import { test, expect, type Page } from '@playwright/test';
import { dismissMobileSidebarIfPresent, openMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * system_3 #12889, UX walk 2026-11-29 AP-1, AP-2 and AP-3 (design ack
 * c82867): every account page has a door back, the sign-in form has a door to
 * the resend page, a cut-off link's heading says the state it is in, and no
 * account page carries the rail's second sign-in form.
 *
 * Every /api call is answered here: nothing reaches a server. Loading a token
 * page sends nothing (signup-token-pages.spec.ts), so a catch-all is enough.
 */

async function open(page: Page, path: string): Promise<void> {
  await page.route(/\/api\//, (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_found', message: 'not stubbed' } }) })
  );
  await page.goto(path);
  await dismissMobileSidebarIfPresent(page);
}

test.describe('#12889 AP-1 a door back from each recovery form', () => {
  for (const [path, testId] of [
    ['/forgot-password', 'forgot-sign-in'],
    ['/resend-verification', 'resend-sign-in'],
  ] as const) {
    test(`${path}: the form ends with "Go to sign in", and it opens sign-in`, async ({ page }) => {
      await open(page, path);
      const form = page.locator('.token-view-card form');
      await expect(form).toBeVisible();
      const back = form.locator(`[data-test="${testId}"]`);
      await expect(back).toHaveText('Go to sign in');
      await expect(back).toHaveClass(/\bnext\b/);
      await back.click();
      await expect(page).toHaveURL(/\/login$/);
    });
  }

  test('the sign-in card leads to the resend page, under "Forgot your password?"', async ({ page }) => {
    await open(page, '/login');
    const card = page.locator('.login-view-card');
    const forgot = card.getByTestId('forgot-link');
    const resend = card.getByTestId('resend-link');
    await expect(resend).toHaveText("Didn't get your confirmation email?");
    const [f, r] = [(await forgot.boundingBox())!, (await resend.boundingBox())!];
    expect(r.y, 'below "Forgot your password?"').toBeGreaterThan(f.y);
    await resend.click();
    await expect(page).toHaveURL(/\/resend-verification$/);
  });

  test('the admin sign-in offers neither recovery link', async ({ page }) => {
    await open(page, '/admin/login');
    await expect(page.getByTestId('resend-link')).toHaveCount(0);
  });

  // design ack c82867, choice 1: the rail is about 136px wide, so the line
  // may wrap there, but it must never be cut off.
  test('in the rail the resend link wraps inside the rail, never clipped', async ({ page }) => {
    await open(page, '/support');
    await openMobileSidebarIfPresent(page);
    const link = page.locator('.sidebar').getByTestId('resend-link');
    await expect(link).toBeVisible();
    // On a phone the drawer slides open over 0.5s after the helper returns,
    // and a read at once measures the closed drawer (system_3 #13562). Poll
    // until it fits: a link clipped in the open drawer never does.
    const fits = () =>
      link.evaluate((el) => {
        const p = el.parentElement!;
        const rail = el.closest('.sidebar')!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          noOverflow: p.scrollWidth <= p.clientWidth,
          inside: box.left >= rail.left - 0.5 && box.right <= rail.right + 0.5,
        };
      });
    await expect.poll(fits, { timeout: 5_000 }).toEqual({ noOverflow: true, inside: true });
  });
});

// design ack c82944, A: on a phone the drawer scrolls as one panel, so the
// added resend line never cuts the nav's last link at the divider (it cut
// 10px of "Support" at 390x844; main already cut 135px at 390x667).
test.describe('#12889 the phone drawer scrolls as one panel', () => {
  for (const height of [667, 844]) {
    test(`at 390x${height} the nav is whole and the sign-in block is reachable`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height });
      await open(page, '/support');
      await openMobileSidebarIfPresent(page);
      const drawer = page.locator('.sidebar.show');
      await expect(drawer).toBeVisible();
      const nav = drawer.locator('.nav-links');
      const support = nav.getByText('Support', { exact: true });
      await expect.poll(async () => {
        const n = await nav.evaluate((el) => [el.scrollHeight, el.clientHeight]);
        const s = (await support.boundingBox())!;
        const b = (await nav.boundingBox())!;
        return { noScroller: n[0] === n[1], supportInside: s.y + s.height <= b.y + b.height + 0.5 };
      }).toEqual({ noScroller: true, supportInside: true });

      if (height === 667) {
        expect(await drawer.evaluate((el) => el.scrollHeight > el.clientHeight), 'the drawer itself scrolls').toBe(true);
        await drawer.evaluate((el) => (el.scrollTop = el.scrollHeight));
        const resend = drawer.getByTestId('resend-link');
        await expect.poll(async () => {
          const r = (await resend.boundingBox())!;
          return r.y >= 0 && r.y + r.height <= height;
        }, { message: 'the resend link is on screen at the drawer\'s end' }).toBe(true);
      }
    });
  }
});

test.describe('#12889 AP-2 a cut-off link says so in its heading', () => {
  for (const [path, incomplete, whole] of [
    ['/reset-password', 'This reset link is incomplete', 'Choose a new password'],
    ['/verify-email', 'This confirmation link is incomplete', 'Confirm your address'],
  ] as const) {
    test(`${path}: no code, "${incomplete}"; with a code, "${whole}"`, async ({ page }) => {
      await open(page, path);
      await expect(page.locator('h1')).toHaveText(incomplete);
      await open(page, `${path}?token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG`);
      await expect(page.locator('h1')).toHaveText(whole);
    });
  }
});

test.describe('#12889 AP-3 no account page carries the rail sign-in form', () => {
  test.skip(({ isMobile }) => isMobile, 'the rail form is the desktop sidebar');
  for (const path of ['/resend-verification', '/reset-password', '/verify-email', '/forgot-password', '/login', '/signup']) {
    test(`${path} hides it`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page, path);
      await expect(page.locator('h1')).toBeVisible();
      await expect(page.locator('.sidebar').getByTestId('forgot-link')).toHaveCount(0);
    });
  }

  test('a content page keeps it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/support');
    await expect(page.locator('.sidebar').getByTestId('forgot-link')).toBeVisible();
  });
});
