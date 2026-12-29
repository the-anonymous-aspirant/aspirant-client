import { test, expect, type Page, type Route } from '@playwright/test';
import { openMobileSidebarIfPresent, seedAdminSession, seedTrustedSession } from './helpers/mockBackend';

/** UX walk AP:1 (system_3 #15178): below 640px a labelled button alone in its
 *  slot takes the 44px touch target, at its natural width, and is unchanged
 *  from 640px up (§3.99 as amended by system_3 #14491; §3.122 P8; D12). These
 *  are the one action on each signed-out page, plus the sidebar's Logout,
 *  the admin sign-in's Continue and /support's donate button, which carry the
 *  same lone button.
 *
 *  Each case is measured at both widths. The 1440 half is the in-spec control:
 *  there the same button keeps its padding-driven height, under 44px, so a
 *  measurement that always read 44 (a wrong locator, a hidden duplicate) fails
 *  instead of passing. */

const json = (status: number, body: unknown) => (route: Route) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

interface Case {
  name: string;
  path: string;
  button: string;
  setup?: (page: Page) => Promise<void>;
  /** Runs after the page loads, before the button is measured. */
  reveal?: (page: Page) => Promise<void>;
}

const CASES: Case[] = [
  { name: 'login: Sign in', path: '/login', button: '.page .login-button' },
  {
    name: 'admin sign-in, session still active: Continue',
    path: '/admin/login?redirect=/admin/users',
    button: '.continue-button',
    setup: seedAdminSession,
  },
  {
    name: 'sidebar, signed in: Logout',
    path: '/',
    button: '.logout-card .login-button',
    setup: seedTrustedSession,
    reveal: openMobileSidebarIfPresent,
  },
  { name: 'forgot password: Send me a reset link', path: '/forgot-password', button: '[data-testid=forgot-submit]' },
  { name: 'resend: Send me a new link', path: '/resend-verification', button: '[data-test="resend-submit"]' },
  {
    name: 'sign-up: Create account',
    path: '/signup',
    button: '[data-testid=signup-submit]',
    setup: (page) => page.route('**/api/signup/status', json(200, { signup_enabled: true })),
  },
  { name: 'reset password: its submit', path: '/reset-password?token=t', button: '.page .action' },
  { name: 'verify email: its confirm', path: '/verify-email?token=t', button: '.page .action' },
  { name: 'not found: Back to the home page', path: '/no-such-page-15178', button: '.not-found-home' },
  { name: 'support: Buy me a coffee', path: '/support', button: '.bmac-button' },
];

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`AP:1 at ${width} ${theme}`, () => {
      test.skip(({ isMobile }) => isMobile, 'widths set by this spec');

      for (const c of CASES) {
        test(c.name, async ({ page }) => {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          if (c.setup) await c.setup(page);
          await page.goto(c.path);
          if (c.reveal) await c.reveal(page);

          const button = page.locator(c.button);
          await expect(button).toHaveCount(1);
          await expect(button).toBeVisible();
          const box = await button.boundingBox();
          expect(box, 'the button has a box').not.toBeNull();
          if (width === 390) {
            expect(box!.height, 'alone in its slot below 640px: the 44px target').toBeGreaterThanOrEqual(44);
          } else {
            expect(box!.height, 'from 640px up: unchanged, padding-driven, under 44px').toBeLessThan(44);
            expect(box!.height, 'and still clears the 24px floor').toBeGreaterThanOrEqual(24);
          }
        });
      }
    });
  }
}
