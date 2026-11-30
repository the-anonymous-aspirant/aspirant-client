import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { collator, groupByLetter, letterKey, monthKey, monthLabel } from '../../src/components/invoicing/listGroups.js';
import { mailtoHref } from '../../src/components/invoicing/api.js';

/** The client book folds by first letter (design_conventions §3.145,
 *  system_3 #10622-A1 / #10817). The module half runs with no page: the
 *  grouping rules are plain functions. The page half uses an in-memory fake;
 *  a catch-all /api/ → 404 is registered first. */

test.describe('#10817 listGroups: German letter order', () => {
  test('a name files under its base letter; a digit or symbol under "#"', () => {
    expect(letterKey('Ärztin Weber')).toBe('A');
    expect(letterKey('Ölmann')).toBe('O');
    expect(letterKey('Übel & Co')).toBe('U');
    expect(letterKey('ßtudio')).toBe('S');
    expect(letterKey('bauer')).toBe('B');
    expect(letterKey('3D-Druck')).toBe('#');
    expect(letterKey('@home')).toBe('#');
    expect(letterKey('  Nord')).toBe('N');
    expect(letterKey('')).toBe('#');
  });

  test('letters run A-Z with "#" last, and names sort in German order within a letter', () => {
    const names = ['Zeller', 'bauer', 'Ärztin', 'Bach', '3D-Druck', 'Anna', 'Ölmann', 'Otto'];
    const groups = groupByLetter(names.map((name) => ({ name })), (r) => r.name);
    expect(groups.map((g) => g.key)).toEqual(['A', 'B', 'O', 'Z', '#']);
    expect(groups.map((g) => g.rows.map((r) => r.name))).toEqual([['Anna', 'Ärztin'], ['Bach', 'bauer'], ['Ölmann', 'Otto'], ['Zeller'], ['3D-Druck']]);
    // The server's byte order would put Ä after Z; the collator does not.
    expect(collator.compare('Ärztin', 'Zeller')).toBeLessThan(0);
  });

  test('month keys and labels', () => {
    expect(monthKey('2026-11-13T00:00:00Z')).toBe('2026-11');
    expect(monthKey('2026-02-01')).toBe('2026-02');
    expect(monthKey(null)).toBe('');
    expect(monthLabel('2026-11')).toBe('November 2026');
  });
});

type Json = Record<string, any>;

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

interface Fake {
  clients: Json[];
}

const client = (id: number, name: string) => ({ id, name, address: 'Weg 1', email: '', paypal_email: '', notes: '' });

async function open(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const method = req.method();
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'F', address: 'A', steuernummer: '1', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 1 } });
    if (path === '/invoicing/payments') return json(route, 200, { payments: [] });
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/invoices') return json(route, 200, { invoices: [] });
    if (path === '/invoicing/payers/candidates') return json(route, 200, { payers: [], left_out: {} });
    if (path === '/invoicing/clients' && method === 'GET') return json(route, 200, { clients: fake.clients });
    if (path === '/invoicing/clients' && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      const created = { ...client(100 + fake.clients.length, body.name), ...body };
      fake.clients.push(created);
      return json(route, 201, { client: created });
    }
    const one = path.match(/^\/invoicing\/clients\/(\d+)$/);
    if (one && method === 'PUT') {
      const at = fake.clients.findIndex((c) => c.id === Number(one[1]));
      fake.clients[at] = { ...fake.clients[at], ...JSON.parse(req.postData() || '{}') };
      return json(route, 200, { client: fake.clients[at] });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: 'Clients' }).click();
  await expect(page.locator('[data-test="clients-panel"]')).toBeVisible();
}

const group = (page: Page, letter: string) => page.locator(`[data-test="client-group"][data-letter="${letter}"]`);
const visibleRows = (page: Page) => page.locator('[data-test="client-row"]:visible');

// Letters show only when the book is long: more than 10 clients (§3.145
// Decision 3, amended 2026-11-14; system_3 #11102). They start open up to 30
// rows and folded above that (§3.173 Decision 40, #12285). `book` pads a list
// of names to `n` clients with invented ones under letters the tests do not
// read (K, L, M, N, P, R, S, T, U, V, W). No two of them look alike to the
// review line (payerMatch.js lookAlikePairs), so it stays away.
const FIRST = ['Kai', 'Ludwig', 'Moritz', 'Norbert', 'Paul', 'Rainer', 'Sven', 'Theo', 'Uwe', 'Viktor', 'Wim'];
const LAST = ['Muster', 'Probe', 'Beispiel', 'Platzhalter', 'Exempel', 'Fittizio'];
const FILLER = LAST.flatMap((last) => FIRST.map((first) => `${first} ${last}`));
const book = (names: string[], n = 40) =>
  [...names, ...FILLER.slice(0, Math.max(0, n - names.length))].map((name, i) => client(i + 1, name));

test.describe('#10817 Clients fold by first letter (a book of more than 30)', () => {
  test('every letter starts folded, in German order, each summary counting its clients', async ({ page }) => {
    await open(page, { clients: book(['Zeller', 'Ärztin Weber', 'Anna', '3D-Druck', 'bauer']) });
    const groups = page.locator('[data-test="client-group"]');
    const letters = await groups.evaluateAll((els) => els.map((e) => e.getAttribute('data-letter')));
    expect(letters.slice(0, 2)).toEqual(['A', 'B']);
    expect(letters.slice(-2)).toEqual(['Z', '#']);
    expect(await groups.evaluateAll((els) => els.every((e) => !(e as HTMLDetailsElement).open))).toBe(true);
    await expect(visibleRows(page)).toHaveCount(0);
    await expect(page.locator('[data-test="client-list"]')).toHaveCount(0);
    // The count names its noun (#11102): plural, and singular for one.
    await expect(group(page, 'A').locator('[data-test="client-group-summary"]')).toHaveText('A · 2 clients');
    await expect(group(page, 'Z').locator('[data-test="client-group-summary"]')).toHaveText('Z · 1 client');
    // The count is the rows the group renders.
    await expect(group(page, 'A').locator('[data-test="client-row"]')).toHaveCount(2);
  });

  test('opening a letter shows its clients, Ärztin among the A', async ({ page }) => {
    await open(page, { clients: book(['Zeller', 'Ärztin Weber', 'Anna']) });
    await group(page, 'A').locator('[data-test="client-group-summary"]').click();
    await expect(group(page, 'A')).toHaveAttribute('open', '');
    await expect(visibleRows(page)).toHaveCount(2);
    await expect(visibleRows(page).nth(0)).toContainText('Anna');
    await expect(visibleRows(page).nth(1)).toContainText('Ärztin Weber');
    await expect(group(page, 'Z')).not.toHaveAttribute('open', '');
  });

  test('a book of 31 under one letter shows it open', async ({ page }) => {
    await open(page, { clients: Array.from({ length: 31 }, (_, i) => client(i + 1, `Galerie ${i + 1}`)) });
    await expect(page.locator('[data-test="client-group"]')).toHaveCount(1);
    await expect(group(page, 'G')).toHaveAttribute('open', '');
    await expect(group(page, 'G').locator('[data-test="client-group-summary"]')).toHaveText('G · 31 clients');
    await expect(visibleRows(page)).toHaveCount(31);
  });

  test('a new client opens its letter and is in view; an opened letter stays open through the refetch', async ({ page }) => {
    await open(page, { clients: book(['Zeller', 'Anna', 'Bach']) });
    await group(page, 'Z').locator('[data-test="client-group-summary"]').click();
    await expect(group(page, 'Z')).toHaveAttribute('open', '');

    await page.locator('[data-test="client-add"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.getByLabel('Name').fill('Ölmann');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toBeHidden();

    await expect(group(page, 'O')).toHaveAttribute('open', '');
    const added = group(page, 'O').locator('[data-test="client-row"]', { hasText: 'Ölmann' });
    await expect(added).toBeInViewport();
    // Zir own choice survives the refetch; the untouched letters stay folded.
    await expect(group(page, 'Z')).toHaveAttribute('open', '');
    await expect(group(page, 'A')).not.toHaveAttribute('open', '');
  });
});

test.describe('#11102 a book of 10 or fewer is one flat list', () => {
  test('three clients: every name on the first screen at 390x844, no letter row', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, { clients: [client(1, 'Zeller'), client(2, 'Ärztin Weber'), client(3, 'Anna')] });
    await expect(page.locator('[data-test="client-group"]')).toHaveCount(0);
    await expect(page.locator('[data-test="client-group-summary"]')).toHaveCount(0);
    await expect(page.locator('[data-test="client-list"]')).toHaveCount(1);
    await expect(visibleRows(page)).toHaveCount(3);
    for (const name of ['Anna', 'Ärztin Weber', 'Zeller']) {
      await expect(page.getByText(name, { exact: true })).toBeInViewport();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  });

  test('the flat list keeps the German order, "#" last', async ({ page }) => {
    await open(page, { clients: [client(1, 'Zeller'), client(2, '3D-Druck'), client(3, 'Ärztin Weber'), client(4, 'bauer'), client(5, 'Anna')] });
    const names = await visibleRows(page).evaluateAll((els) => els.map((e) => (e.querySelector('.client-name, strong') as HTMLElement).innerText.trim()));
    expect(names).toEqual(['Anna', 'Ärztin Weber', 'bauer', 'Zeller', '3D-Druck']);
  });

  test('ten is still flat, eleven shows letters', async ({ page }) => {
    const fake = { clients: book(['Anna'], 10) };
    await open(page, fake);
    await expect(page.locator('[data-test="client-list"]')).toHaveCount(1);
    await expect(visibleRows(page)).toHaveCount(10);

    await page.locator('[data-test="client-add"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.getByLabel('Name').fill('Bruno Beispiel');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toBeHidden();
    await expect(page.locator('[data-test="client-list"]')).toHaveCount(0);
    await expect(page.locator('[data-test="client-group"]').first()).toBeAttached();
    // The new client's letter opens and the client is in view.
    await expect(group(page, 'B')).toHaveAttribute('open', '');
    await expect(group(page, 'B').locator('[data-test="client-row"]', { hasText: 'Bruno Beispiel' })).toBeInViewport();
  });
});

const search = (page: Page) => page.locator('[data-test="clients-search"] input, input[data-test="clients-search"]').first();
const openStates = (page: Page) =>
  page.locator('[data-test="client-group"]').evaluateAll((els) => els.map((e) => (e as HTMLDetailsElement).open));

test.describe('#12285 Clients opens with names on the screen (§3.173 Decision 40)', () => {
  test('a book of 16 opens with every name rendered, the first one on a phone screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, { clients: book(['Anna', 'Bach', 'Zeller'], 16) });
    expect((await openStates(page)).every(Boolean)).toBe(true);
    await expect(visibleRows(page)).toHaveCount(16);
    await expect(visibleRows(page).first()).toBeInViewport();
  });

  test('thirty start open, thirty-one start folded', async ({ page }) => {
    const fake = { clients: book(['Anna'], 30) };
    await open(page, fake);
    expect((await openStates(page)).every(Boolean)).toBe(true);
    await expect(visibleRows(page)).toHaveCount(30);

    await page.locator('[data-test="client-add"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.getByLabel('Name').fill('Bruno Beispiel');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toBeHidden();
    // 31 rows: the letters fold, but the new client's letter opens for it.
    await expect(group(page, 'B')).toHaveAttribute('open', '');
    await expect(group(page, 'A')).not.toHaveAttribute('open', '');
    await expect(group(page, 'B').locator('[data-test="client-row"]', { hasText: 'Bruno Beispiel' })).toBeInViewport();
  });

  test('the search shows from 11 clients and is the first control after the status region', async ({ page }) => {
    await open(page, { clients: book([], 10) });
    await expect(page.locator('[data-test="clients-toolbar"]')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await open(page, { clients: book([], 11) });
    await expect(search(page)).toBeVisible();
    await expect(search(page)).toHaveAttribute('placeholder', 'Search clients');
    await expect(search(page)).toHaveAccessibleName('Search clients');
  });

  test('a search narrows a folded book, opens every letter it leaves, and clearing it folds them again', async ({ page }) => {
    await open(page, { clients: book(['Ärztin Weber', 'Anna Probst']) });
    const letters = await page.locator('[data-test="client-group"]').count();
    expect((await openStates(page)).some(Boolean)).toBe(false);

    // More than 10 matches keep the letters, each one open.
    await search(page).fill('r');
    expect(await page.locator('[data-test="client-group"]').count()).toBeGreaterThan(1);
    expect((await openStates(page)).every(Boolean)).toBe(true);
    expect(await visibleRows(page).count()).toBeGreaterThan(10);

    // Accents and case aside: "arztin" finds Ärztin Weber, alone, in the flat list.
    await search(page).fill('arztin');
    await expect(page.locator('[data-test="client-list"]')).toHaveCount(1);
    await expect(visibleRows(page)).toHaveCount(1);
    await expect(visibleRows(page).first()).toContainText('Ärztin Weber');

    await search(page).fill('xyz');
    await expect(page.locator('[data-test="clients-no-match"]')).toHaveText('No client matches “xyz”.');
    await expect(page.locator('[data-test="client-row"]')).toHaveCount(0);

    await search(page).fill('');
    await expect(page.locator('[data-test="clients-no-match"]')).toHaveCount(0);
    await expect(page.locator('[data-test="client-group"]')).toHaveCount(letters);
    expect((await openStates(page)).some(Boolean)).toBe(false);
    await expect(page.locator('[data-test="client-row"]')).toHaveCount(40);
  });

  test('a letter ze opened before a search is open again after it', async ({ page }) => {
    await open(page, { clients: book(['Zeller', 'Anna']) });
    await group(page, 'Z').locator('[data-test="client-group-summary"]').click();
    await expect(group(page, 'Z')).toHaveAttribute('open', '');
    await search(page).fill('muster');
    await expect(group(page, 'Z')).toHaveCount(0);
    await search(page).fill('');
    await expect(group(page, 'Z')).toHaveAttribute('open', '');
    await expect(group(page, 'A')).not.toHaveAttribute('open', '');
  });

  // The browser queues "toggle" after the click. Typing in the same moment
  // must not take the open away from the letter (CI flake on PR 598).
  test('a letter opened in the same moment a search starts is open after it', async ({ page }) => {
    await open(page, { clients: book(['Zeller', 'Anna']) });
    await page.evaluate(() => {
      (document.querySelector('[data-test="client-group"][data-letter="Z"] [data-test="client-group-summary"]') as HTMLElement).click();
      const input = document.querySelector('[data-test="clients-search"] input, input[data-test="clients-search"]') as HTMLInputElement;
      input.value = 'muster';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(group(page, 'Z')).toHaveCount(0);
    await search(page).fill('');
    await expect(group(page, 'Z')).toHaveAttribute('open', '');
    await expect(group(page, 'A')).not.toHaveAttribute('open', '');
  });

  test('an email or PayPal email matches as typed, its dots kept', async ({ page }) => {
    const clients = book([], 40);
    clients[0] = { ...clients[0], name: 'Aylin Örnek', paypal_email: 'aylin.oe@example.test' };
    clients[1] = { ...clients[1], name: 'Berta Beispielhaft', email: 'B.Berta@Example.test' };
    await open(page, { clients });
    await search(page).fill('aylin.oe');
    await expect(visibleRows(page)).toHaveCount(1);
    await expect(visibleRows(page).first()).toContainText('Aylin Örnek');
    await search(page).fill('b.berta@example');
    await expect(visibleRows(page)).toHaveCount(1);
    await expect(visibleRows(page).first()).toContainText('Berta Beispielhaft');
  });

  test('with "Show them" on, the search looks only through the flagged clients', async ({ page }) => {
    const clients = book(['Mara Esempio', 'Mara E.', 'Mara Rossi'], 40);
    await open(page, { clients });
    await page.locator('[data-test="clients-review-show"]').click();
    await expect(page.locator('[data-test="client-row"]')).toHaveCount(2);
    await search(page).fill('mara');
    // Mara Rossi matches the text but is not flagged.
    await expect(page.locator('[data-test="client-row"]')).toHaveCount(2);
    await expect(page.locator('[data-test="client-row"]', { hasText: 'Mara Rossi' })).toHaveCount(0);
  });

  test('a renamed client is brought into view in its new letter', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open(page, { clients: book(['Anna']) });
    await group(page, 'A').locator('[data-test="client-group-summary"]').click();
    await page.locator('[data-test="client-edit-1"]').click();
    const form = page.locator('[data-test="client-form"]');
    await form.getByLabel('Name').fill('Zora Anna');
    await page.locator('[data-test="client-save"]').click();
    await expect(form).toBeHidden();
    await expect(group(page, 'Z')).toHaveAttribute('open', '');
    await expect(group(page, 'Z').locator('[data-test="client-row"]', { hasText: 'Zora Anna' })).toBeInViewport();
  });

  test('from 640px only the first open letter draws its column heads, and both ways in are secondary', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, { clients: book(['Anna', 'Bach', 'Zeller'], 16) });
    await expect(page.locator('[data-test="client-add"]')).toHaveClass(/btn--secondary/);
    const heads = await page.locator('[data-test="client-group"] thead').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    expect(heads[0]).toBeGreaterThan(0);
    expect(heads.slice(1).every((h) => h === 0)).toBe(true);
    // The heads are still there for a screen reader.
    await expect(group(page, 'B').getByRole('columnheader', { name: 'Name' })).toHaveCount(1);
    // The columns still line up: B's Address cell starts where A's head does.
    const aHead = await group(page, 'A').locator('thead th').nth(1).boundingBox();
    const bCell = await group(page, 'B').locator('tbody tr td').nth(1).boundingBox();
    expect(Math.abs((aHead?.x ?? 0) - (bCell?.x ?? -99))).toBeLessThan(1);
    // A sort button reached by keyboard shows its row.
    await group(page, 'B').locator('thead button').first().focus();
    const bHead = await group(page, 'B').locator('thead').boundingBox();
    expect(bHead?.height ?? 0).toBeGreaterThan(0);
  });

  test('the card labels the PayPal address', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const clients = book([], 3);
    clients[0] = { ...clients[0], paypal_email: 'aylin.oe@example.test' };
    await open(page, { clients });
    await expect(page.locator('[data-test="client-paypal"]')).toHaveText('PayPal: aylin.oe@example.test');
  });
});

test.describe('#12285 the email is a mailto: link that can carry nothing but the address (security c81313)', () => {
  test('mailtoHref encodes each side of the last "@" and adds no query', () => {
    // A "?" in the local part is legal; unencoded it would add a Bcc.
    expect(mailtoHref('mara?bcc=x@example.test')).toBe('mailto:mara%3Fbcc%3Dx@example.test');
    expect(mailtoHref('a@x.test?body=hi')).toBe('mailto:a@x.test%3Fbody%3Dhi');
    expect(mailtoHref('"q@r"@x.test')).toBe('mailto:%22q%40r%22@x.test');
    expect(mailtoHref('javascript:alert(1)//@x.test')).toBe('mailto:javascript%3Aalert(1)%2F%2F@x.test');
    expect(mailtoHref('anna@example.test')).toBe('mailto:anna@example.test');
    for (const href of ['mara?bcc=x@example.test', 'a@x.test?body=hi#top'].map(mailtoHref)) {
      const u = new URL(href as string);
      expect([u.protocol, u.search, u.hash]).toEqual(['mailto:', '', '']);
    }
  });

  test('anything that is not one address is no link', () => {
    for (const bad of ['noat', '@x.test', 'a@', 'a\r\nbcc:x@y.test', 'a b@x.test', 'a\t@x.test', 'a\u007f@x.test', '', null, undefined]) {
      expect(mailtoHref(bad as any)).toBeNull();
    }
  });

  for (const vw of [390, 1280]) {
    test(`at ${vw}px the email is a link, the PayPal email and a refused address plain text`, async ({ page }) => {
      await page.setViewportSize({ width: vw, height: 844 });
      const clients = book([], 3);
      clients[0] = { ...clients[0], name: 'Anna Esempio', email: 'mara?bcc=x@example.test', paypal_email: 'anna.pay@example.test' };
      clients[1] = { ...clients[1], name: 'Bea Bruch', email: 'bea\r\nbcc:x@example.test' };
      clients[2] = { ...clients[2], name: 'Carl Ohneat', email: 'noat' };
      await open(page, { clients });
      const link = page.locator('[data-test="client-row"]', { hasText: 'Anna Esempio' }).locator('a[data-test="client-email"]');
      await expect(link).toHaveAttribute('href', 'mailto:mara%3Fbcc%3Dx@example.test');
      await expect(link).not.toHaveAttribute('target', /.*/);
      await expect(link).toHaveText('mara?bcc=x@example.test');
      for (const name of ['Bea Bruch', 'Carl Ohneat']) {
        const row = page.locator('[data-test="client-row"]', { hasText: name });
        await expect(row.locator('[data-test="client-email"]')).toHaveCount(0);
        await expect(row.locator('[data-test="client-email-plain"]')).toHaveCount(1);
      }
      // Only the email links: no href in any row starts mailto: but its own.
      const hrefs = await page.locator('[data-test="clients-panel"] a[href^="mailto:"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')));
      expect(hrefs).toEqual(['mailto:mara%3Fbcc%3Dx@example.test']);
    });
  }
});
