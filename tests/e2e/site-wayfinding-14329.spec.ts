import { test, expect, type Page, type Route } from '@playwright/test';
import { dismissMobileSidebarIfPresent, openMobileSidebarIfPresent, seedAdminSession } from './helpers/mockBackend';

/**
 * system_3 #14329, from the UX walk of 2026-12-14 (#14284), design ack c91835.
 *
 * AA.2: an admin page says where it sits. Admin stays lit on every /admin/...
 *   page, and "← Admin" stands above the h1 through the same header the
 *   application pages use. The Christmas cards page is at
 *   /member/personal/christmas, so it lights Member and goes back to Member.
 * AG.2: every page's tab is "<its h1> · The Aspirant".
 * AA.3: Browser Flows has its subtitle and a banner at the cards' width;
 *   Card Editor's subtitle is the admin pages' one subtitle; a Users date
 *   never breaks inside its day or time, Delete is never trimmed; Comment
 *   shows only when some user has one. (The tile's
 *   "imports" is asserted in admin-tiles-glance.spec.ts.)
 * AA.5: a sidebar icon shows its registry glyph, in the drawing's box, from
 *   the first render, and keeps it when the drawing fails.
 * AA.6: the avatar's initial is dark ink on the amber.
 *
 * Every user and value here is invented.
 */

const json = (body: unknown, status = 200) => (route: Route) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const user = (ID: number, username: string, comment = '') => ({
  ID,
  username,
  email: `${username}@example.com`,
  access_role: ID === 1 ? 'Admin' : 'Member',
  comment,
  email_verified_at: '2026-01-04T10:00:00Z',
  CreatedAt: '2026-12-14T06:47:00Z',
  UpdatedAt: '2026-12-14T06:47:00Z',
});

// `after` routes are registered last, so they win over the catch-all
// (Playwright tries the most recently added route first).
async function openAdmin(
  page: Page,
  path: string,
  users = [user(1, 'walk-admin'), user(2, 'walk-member')],
  after: (p: Page) => Promise<void> = async () => {}
) {
  await seedAdminSession(page);
  await page.route(/\/api\//, json({}, 404));
  await page.route('**/api/data_models/users', json({ items: users, total: users.length, page: 1, page_size: 20 }));
  await page.route('**/api/signup/status', json({ signup_enabled: true }));
  await page.route(/\/api\/health$/, json({ status: 'healthy', service: 'aspirant-server', checks: { database: 'ok' } }));
  await after(page);
  await page.goto(path);
  await dismissMobileSidebarIfPresent(page);
}

/** sRGB channels 0..1 from `rgb()`, `rgba()` or `color(srgb …)`. */
const channels = (css: string) => {
  const nums = (css.match(/[\d.]+/g) ?? []).map(Number);
  return css.startsWith('color(') ? nums.slice(0, 3) : nums.slice(0, 3).map((n) => n / 255);
};
const contrast = (a: string, b: string) => {
  const lum = (css: string) => {
    const [r, g, bl] = channels(css).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const ADMIN_PAGES = [
  ['Users', '/admin/users'],
  ['Assets', '/admin/assets'],
  ['Voice Commander', '/admin/voice-commander'],
  ['System Health', '/admin/system-health'],
  ['Failed imports', '/admin/import-failures'],
  ['Advisor', '/admin/advisor'],
  ['Browser Flows', '/admin/browser-flows'],
  ['Kvitto Maker', '/admin/tools/kvitto'],
  ['Card Editor', '/admin/cardgen'],
] as const;

const navItem = (page: Page, label: string) => page.locator('.nav-links a', { hasText: label });

for (const width of [390, 1440]) {
  test.describe(`AA.2 at ${width}`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height: width === 390 ? 844 : 900 }));

    for (const [title, path] of ADMIN_PAGES) {
      test(`${title}: "← Admin" above the h1, and Admin lit`, async ({ page }) => {
        await openAdmin(page, path);
        const back = page.locator('[data-test="application-back"]');
        await expect(page.locator('h1').first()).toHaveText(title);
        await expect(back).toHaveText(/^←?\s*Admin$/);
        await expect(back).toHaveAttribute('href', '/admin');
        const [b, h] = await Promise.all([back.boundingBox(), page.locator('h1').first().boundingBox()]);
        expect(b!.height, 'a 44px target').toBeGreaterThanOrEqual(44);
        expect(b!.y + b!.height, 'above the h1').toBeLessThanOrEqual(h!.y + 1);
        await expect(page).toHaveTitle(`${title} · The Aspirant`);
        await openMobileSidebarIfPresent(page);
        await expect(navItem(page, 'Admin')).toHaveClass(/\bactive\b/);
      });
    }

    test('the Christmas cards page lights Member and goes back to Member', async ({ page }) => {
      await openAdmin(page, '/member/personal/christmas');
      const back = page.locator('[data-test="application-back"]');
      await expect(back).toHaveText(/^←?\s*Member$/);
      await expect(back).toHaveAttribute('href', '/member');
      await openMobileSidebarIfPresent(page);
      await expect(navItem(page, 'Member')).toHaveClass(/\bactive\b/);
      await expect(navItem(page, 'Admin')).not.toHaveClass(/\bactive\b/);
    });

    test('a member page lights Member', async ({ page }) => {
      await openAdmin(page, '/member/shared/translator');
      await openMobileSidebarIfPresent(page);
      await expect(navItem(page, 'Member')).toHaveClass(/\bactive\b/);
    });

    test('a back link takes the reader to Admin', async ({ page }) => {
      await openAdmin(page, '/admin/users');
      await page.locator('[data-test="application-back"]').click();
      await expect(page).toHaveURL(/\/admin$/);
      await expect(page.locator('h1').first()).toHaveText('Admin');
    });
  });
}

test.describe('AG.2: every page is titled by its h1', () => {
  for (const [path, title] of [
    ['/applications', 'Applications'],
    ['/quizzes/rbguesser', 'RGB Guesser'],
    ['/quizzes/timeline-tech', 'Innovation Quiz'],
    ['/games/wordweaver', 'WordWeaver'],
    ['/member', 'Member'],
    ['/member/personal/invoicing', 'Invoices'],
    ['/profile', 'Your profile'],
  ] as const) {
    test(`${path} is "${title} · The Aspirant"`, async ({ page }) => {
      await openAdmin(page, path);
      await expect(page.locator('h1').first()).toHaveText(title);
      await expect(page).toHaveTitle(`${title} · The Aspirant`);
    });
  }
});

test.describe('AA.3: small admin defects', () => {
  test('Browser Flows: its tile\'s subtitle, and the outage banner at the cards\' width', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedAdminSession(page);
    await page.route(/\/api\//, json({}, 404));
    await page.route(/\/api\/browser-flows/, json({ detail: 'down' }, 503));
    await page.goto('/admin/browser-flows');
    await expect(page.locator('h2.page-subtitle')).toHaveText('Selenium flow runs and their probes');
    const banner = page.locator('.status-banner');
    await expect(banner).toBeVisible();
    expect((await banner.boundingBox())!.width).toBeLessThanOrEqual(900);
  });

  test('Card Editor: the subtitle is the admin pages\' one subtitle', async ({ page }) => {
    await openAdmin(page, '/admin/cardgen');
    const sub = page.locator('h2.page-subtitle');
    await expect(sub).toContainText('Templated cards for the Constellations game');
    const size = await sub.evaluate((el) => getComputedStyle(el).fontSize);
    const users = await (async () => {
      await page.goto('/admin/users');
      return page.locator('h2.page-subtitle').evaluate((el) => getComputedStyle(el).fontSize);
    })();
    expect(size).toBe(users);
  });

  // A stamp never breaks inside its day or its time, and breaks between them
  // only when the table is tight; Delete is never trimmed for it.
  // The first cut made the whole stamp unbreakable, and the table's yield
  // (§3.119) then trimmed its widest column: Actions, with Delete under the
  // ellipsis at 1440 (as it already was at 1024 and 1280).
  for (const width of [390, 1024, 1280, 1440, 1920]) {
    test(`Users at ${width}: dates and Delete are whole, and Comment only when a user has one`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await openAdmin(page, '/admin/users');
      await expect(page.getByText('2026-12-14 06:47 UTC').first()).toBeVisible();
      const lines = (loc) =>
        loc.evaluate((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
        });
      for (const d of await page.locator('.user-date').all()) {
        for (const part of await d.locator('.user-date__part').all()) expect(await lines(part), 'a day or a time never breaks').toBe(1);
        if (width === 1920) expect(await lines(d), 'with room, a stamp is one line').toBe(1);
        const cell = await d.evaluate((el) => {
          const td = el.closest('td');
          return { clipped: td.scrollWidth > td.clientWidth + 1, title: td.getAttribute('title') };
        });
        // At 1024 (a 760px table) the eight columns' narrowest still overflow,
        // so the table's yield trims dates there, each keeping its stamp as
        // its title. From 1280 up a date is never trimmed.
        if (width >= 1280) expect(cell.clipped, 'a date is never trimmed').toBe(false);
        else if (cell.clipped) expect(cell.title, 'a trimmed date keeps its stamp').toBe('2026-12-14 06:47 UTC');
      }
      const del = page.getByRole('button', { name: 'Delete', exact: true }).first();
      await expect(del).toBeVisible();
      const shown = await del.evaluate((b) => {
        const cell = b.closest('td') ?? b.closest('.data-table__card') ?? b.parentElement;
        const cs = getComputedStyle(cell);
        const r = b.getBoundingClientRect();
        const c = cell.getBoundingClientRect();
        const clips = cs.overflow !== 'visible';
        return clips ? Math.min(r.right, c.right - parseFloat(cs.paddingRight)) - r.left >= r.width - 0.5 : true;
      });
      expect(shown, 'Delete is never under the ellipsis').toBe(true);
      if (width >= 1024) await expect(page.getByRole('columnheader', { name: 'Comment' })).toHaveCount(0);
      await expect(page.getByText('Comment', { exact: true })).toHaveCount(0);
    });
  }

  test('Users: one comment brings the Comment column back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openAdmin(page, '/admin/users', [user(1, 'walk-admin'), user(2, 'walk-member', 'Signed up at the fair')]);
    await expect(page.getByRole('columnheader', { name: 'Comment' })).toHaveCount(1);
    await expect(page.getByText('Signed up at the fair')).toBeVisible();
  });
});

test.describe('AA.5: a sidebar icon is its glyph until the drawing arrives', () => {
  const GLYPHS = [['Home', '⌂'], ['Applications', '◇'], ['Member', '♥'], ['Admin', '⚙'], ['Support', '⊔']] as const;

  for (const width of [390, 1440]) {
    test(`every drawing failed, ${width}: each item keeps its glyph in the drawing's box`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await openAdmin(page, '/admin', undefined, (p) => p.route(/\/api\/fetch-object\//, json({}, 404)));
      await openMobileSidebarIfPresent(page);
      for (const [label, glyph] of GLYPHS) {
        const g = navItem(page, label).locator('[data-test="sidebar-glyph"]');
        await expect(g, label).toHaveText(glyph);
        const box = await g.boundingBox();
        expect([Math.round(box!.width), Math.round(box!.height)], `${label}: the drawing's 45px box`).toEqual([45, 45]);
        const [ink, ground] = await g.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
        expect(contrast(ink, ground), `${label}: the glyph is legible on its tile`).toBeGreaterThanOrEqual(4.5);
      }
      await expect(page.locator('.nav-links .sidebar-image.error')).toHaveCount(0);
    });
  }

  test('the glyph is there before any drawing answers, and the label does not move when it arrives', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    await openAdmin(page, '/admin', undefined, (p) =>
      p.route(/\/api\/fetch-object\//, async (route) => {
        await held;
        await route.fulfill({ status: 200, contentType: 'image/png', body: png });
      })
    );
    const item = navItem(page, 'Admin');
    await expect(item.locator('[data-test="sidebar-glyph"]')).toHaveText('⚙');
    const before = await item.locator('#sidebar-link').boundingBox();
    release();
    await expect(item.locator('img.sidebar-image')).toBeVisible();
    await expect(item.locator('[data-test="sidebar-glyph"]')).toHaveCount(0);
    const after = await item.locator('#sidebar-link').boundingBox();
    expect(Math.round(after!.y)).toBe(Math.round(before!.y));
  });
});

test.describe('AA.6: the avatar initial is dark ink on the amber', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`/profile and the sidebar, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.addInitScript((t) => localStorage.setItem('theme', t), scheme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await openAdmin(page, '/profile');
      const initials = page.locator('.user-avatar-initials');
      await expect(initials.first()).toBeVisible();
      for (const el of await initials.all()) {
        // The amber is the wrapper's (.user-avatar); the initial is its text.
        const [ink, ground] = await el.evaluate((n) => [getComputedStyle(n).color, getComputedStyle(n.parentElement!).backgroundColor]);
        expect(contrast(ink, ground), `ink ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
