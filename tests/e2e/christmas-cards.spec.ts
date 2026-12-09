import { test, expect, type Page, type Route } from '@playwright/test';
import {
  seedAdminSession,
  seedTrustedSessionAs,
  seedViewerSession,
  dismissMobileSidebarIfPresent,
} from './helpers/mockBackend';

/** system_3 #12582: the Christmas cards, an admin-only picture puzzle, with
 *  design_agent's ack c78601. The words are the answers of a real hunt and
 *  this repository is public, so every word, picture and sentence here is
 *  invented. The server is faked in memory below; aspirant-server PR 258's own
 *  tests hold its half (no word on Play, a locked picture is a 404, the Admin
 *  gate on every route). */

const WORDS = ['Alpha', 'Bravo two', 'Charlie', 'Delta', 'Echo', 'Fox trot', 'Golf'];
const SENTENCE = 'An invented closing line for the test.';
// A one-pixel PNG; the fake reports a 4:3 card so the box keeps that ratio.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const norm = (s: string) => s.trim().split(/\s+/).join(' ').toLowerCase();

type Fake = {
  words: string[];
  solved: number;
  solvedAt: string[];
  sentence: string;
  answerStatus: number;
  posts: number;
  // #12780: each card's opening time (null is open now), the server's clock,
  // and the bodies Control's opening-times saves sent.
  opensAt: (string | null)[];
  now: string;
  opensPuts: unknown[];
  // #12879: cards drawn with no picture.
  noPicture: number[];
  // #12780: a slow picture (ms), and a hold on Play's answer while set.
  pictureDelay: number;
  playHold: Promise<void> | null;
};

function newFake(solved = 0): Fake {
  return {
    words: [...WORDS],
    solved,
    solvedAt: Array.from({ length: solved }, () => '2026-11-27T14:02:00Z'),
    sentence: SENTENCE,
    answerStatus: 200,
    posts: 0,
    opensAt: Array.from({ length: 7 }, () => null),
    now: '2026-12-01T12:00:00Z',
    opensPuts: [],
    noPicture: [],
    pictureDelay: 0,
    playHold: null,
  };
}

const isOpen = (f: Fake, n: number) => !f.opensAt[n - 1] || Date.parse(f.now) >= Date.parse(f.opensAt[n - 1] as string);

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

function control(f: Fake) {
  return {
    total: 7,
    solved: f.solved,
    sentence: f.sentence,
    cards: f.words.map((word, i) => ({
      number: i + 1,
      word,
      has_picture: !f.noPicture.includes(i + 1),
      width: 400,
      height: 300,
      state: i < f.solved ? 'solved' : i === f.solved ? 'current' : 'locked',
      solved_at: i < f.solved ? f.solvedAt[i] : null,
      opens_at: f.opensAt[i],
    })),
    now: f.now,
  };
}

async function install(page: Page, f: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => route.fulfill({ status: 204, body: '' }));
  await page.route(/\/api\/christmas\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api\/christmas/, '');
    const m = path.match(/\/cards\/(\d+)\//);
    const n = m ? Number(m[1]) : 0;
    if (req.method() === 'GET' && path === '/play') {
      if (f.playHold) await f.playHold;
      if (f.solved === 7) {
        return json(route, 200, {
          total: 7,
          done: true,
          sentence: f.sentence,
          cards: f.words.map((_, i) => ({ number: i + 1, ready: true, open: true, opens_at: f.opensAt[i], width: 400, height: 300 })),
          now: f.now,
        });
      }
      const c = f.solved + 1;
      // #13666: when the next card opens, while that is still to come.
      const next = c < 7 ? f.opensAt[c] : null;
      return json(route, 200, {
        total: 7,
        done: false,
        current: c,
        // #13677: a card with no picture is not set up, as the server says.
        card: { number: c, ready: !f.noPicture.includes(c), open: isOpen(f, c), opens_at: f.opensAt[c - 1], width: 400, height: 300 },
        next_opens_at: next && Date.parse(next) > Date.parse(f.now) ? next : null,
        now: f.now,
      });
    }
    if (req.method() === 'GET' && /^\/(control\/)?cards\/\d+\/picture$/.test(path)) {
      if (!path.startsWith('/control') && (n > f.solved + 1 || (n === f.solved + 1 && !isOpen(f, n)))) {
        return json(route, 404, { error: { code: 'not_found' } });
      }
      if (f.pictureDelay && !path.startsWith('/control')) await new Promise((r) => setTimeout(r, f.pictureDelay));
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    }
    if (req.method() === 'POST' && path.endsWith('/answer')) {
      f.posts += 1;
      if (f.answerStatus !== 200) return json(route, f.answerStatus, { error: { code: 'internal' } });
      if (n !== f.solved + 1) return json(route, 409, { error: { code: 'not_current' } });
      if (!isOpen(f, n)) return json(route, 409, { error: { code: 'not_open' } });
      const { answer } = req.postDataJSON();
      if (norm(answer) !== norm(f.words[n - 1])) return json(route, 200, { correct: false });
      f.solved = n;
      f.solvedAt[n - 1] = '2026-11-27T15:30:00Z';
      return json(route, 200, { correct: true, done: n === 7 });
    }
    if (req.method() === 'GET' && path === '/control') return json(route, 200, control(f));
    if (req.method() === 'PUT' && path.endsWith('/word')) {
      const { word } = req.postDataJSON();
      if (word.length > 20) return json(route, 400, { error: { code: 'too_long', field: 'word', limit: 20 } });
      f.words[n - 1] = word;
      return json(route, 200, control(f));
    }
    if (req.method() === 'PUT' && path === '/control/sentence') {
      f.sentence = req.postDataJSON().sentence;
      return json(route, 200, control(f));
    }
    if (req.method() === 'PUT' && path === '/control/opens') {
      const body = req.postDataJSON();
      f.opensPuts.push(body);
      f.opensAt = body.opens_at;
      return json(route, 200, control(f));
    }
    if (req.method() === 'POST' && path === '/control/reset') {
      const { to } = req.postDataJSON();
      f.solved = Math.min(f.solved, to - 1);
      f.solvedAt = f.solvedAt.slice(0, f.solved);
      return json(route, 200, control(f));
    }
    return json(route, 404, { error: { code: 'not_found' } });
  });
}

const field = (page: Page) => page.locator('[data-test="christmas-word"]');
const tryButton = (page: Page) => page.locator('[data-test="christmas-try"]');
const status = (page: Page) => page.locator('[data-test="christmas-status"]');
const cardLine = (page: Page) => page.locator('[data-test="christmas-card-line"]');

const PATH = '/member/personal/christmas';
const nextLine = (page: Page) => page.locator('[data-test="christmas-next"]');
const huntLine = (page: Page) => page.locator('[data-test="christmas-hunt-line"]');

/** system_3 #13666 (operator c86538, design ack c86584): flowah plays from zir
 *  own Personal apps and sees Play alone; the admin keeps Play and Control. */
test.describe('/member/personal/christmas: the player, and who else may open it', () => {
  test('vinoly opens Christmas cards from the Personal apps and sees Play alone', async ({ page }) => {
    await seedTrustedSessionAs(page, 'vinoly');
    await install(page, newFake());
    await page.goto('/member');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('.application-card', { hasText: 'Christmas cards' }).click();
    await expect(page).toHaveURL(/\/member\/personal\/christmas$/);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(page.locator('[data-test="christmas-picture"]')).toBeVisible();
    // One tab is not a choice: no tab row, and Play is not a tab panel.
    await expect(page.locator('[data-test="christmas-app"] [role="tablist"]')).toHaveCount(0);
    await expect(page.locator('[data-test="christmas-tab-control"]')).toHaveCount(0);
    await expect(page.locator('[data-test="christmas-panel-play"]')).not.toHaveAttribute('role', 'tabpanel');
    await expect(huntLine(page)).toHaveCount(0);
  });

  test('vinoly at /control is put on Play in place, so Back does not return to it', async ({ page }) => {
    await seedTrustedSessionAs(page, 'vinoly');
    await install(page, newFake());
    await page.goto('/member');
    await page.goto(`${PATH}/control`);
    await expect(page).toHaveURL(/\/member\/personal\/christmas$/);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(page.locator('[data-test="christmas-panel-control"]')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/member$/);
  });

  test('a Member who is not the player is told the app is not theirs, and nothing is asked of the server', async ({ page }) => {
    await seedTrustedSessionAs(page, 'robert');
    const asked: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/christmas/')) asked.push(r.url());
    });
    await install(page, newFake());
    await page.goto(PATH);
    await expect(page.locator('[data-test="christmas-forbidden"]')).toContainText('The Christmas cards are not available to your account');
    await expect(page.locator('[data-test="christmas-play"]')).toHaveCount(0);
    await expect(page.locator('[data-test="christmas-tab-control"]')).toHaveCount(0);
    expect(asked).toEqual([]);
  });

  test('a Viewer is sent home', async ({ page }) => {
    await seedViewerSession(page);
    await install(page, newFake());
    await page.goto(PATH);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('[data-test="christmas-app"]')).toHaveCount(0);
  });

  test('the old admin addresses land on the same section', async ({ page }) => {
    await seedAdminSession(page);
    await install(page, newFake());
    await page.goto('/admin/christmas');
    await expect(page).toHaveURL(/\/member\/personal\/christmas$/);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await page.goto('/admin/christmas/control');
    await expect(page).toHaveURL(/\/member\/personal\/christmas\/control$/);
    await expect(page.locator('[data-test="christmas-panel-control"]')).toBeVisible();
  });

  test("the admin is told it is flowah's one hunt, on Play and on Control", async ({ page }) => {
    await seedAdminSession(page);
    await install(page, newFake());
    await page.goto(PATH);
    const line = "This is flowah's hunt. A card you solve in Play is solved for zir too.";
    await expect(huntLine(page)).toHaveText(line);
    await expect(page.locator('[data-test="christmas-tab-control"]')).toBeVisible();
    await page.locator('[data-test="christmas-tab-control"]').click();
    await expect(page).toHaveURL(/\/member\/personal\/christmas\/control$/);
    await expect(huntLine(page)).toHaveText(line);
    await expect(huntLine(page)).not.toHaveAttribute('aria-live', /.+/);
  });
});

test.describe('/member/personal/christmas: Play', () => {
  test('from the tile to card 1; a wrong word keeps the card; a right one moves on', async ({ page }) => {
    await seedAdminSession(page);
    await install(page, newFake());
    await page.goto('/admin');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('.application-card', { hasText: 'Christmas cards' }).click();
    await expect(page).toHaveURL(/\/member\/personal\/christmas$/);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(page.locator('[data-test="christmas-picture"]')).toBeVisible();
    await expect(field(page)).toHaveAttribute('maxlength', '20');
    // #13666: no opening time is set, so there is no next card's line.
    await expect(nextLine(page)).toHaveCount(0);

    await field(page).fill('Bravo');
    await tryButton(page).click();
    await expect(status(page)).toHaveText('Not this one. Try again.');
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue('Bravo');
    expect(await field(page).evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!)).toBe(5);

    // Capitals and extra spaces do not matter.
    await field(page).fill('  ALPHA ');
    await field(page).press('Enter');
    await expect(cardLine(page)).toHaveText('Card 2 of 7');
    await expect(cardLine(page)).toBeFocused();
    await expect(field(page)).toHaveValue('');
    // #12780: the message stays until the next Try.
    await expect(status(page)).toHaveText('Right! On to card 2.');
  });

  test('a failed check is not a wrong word; an empty field sends nothing', async ({ page }) => {
    const fake = newFake();
    await seedAdminSession(page);
    await install(page, fake);
    await page.goto(PATH);
    await dismissMobileSidebarIfPresent(page);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');

    await field(page).fill('   ');
    await tryButton(page).click();
    await expect(status(page)).toHaveText('');
    expect(fake.posts).toBe(0);

    fake.answerStatus = 500;
    await field(page).fill('Alpha');
    await tryButton(page).click();
    await expect(status(page)).toHaveText("Couldn't check that. Try again.");
    await expect(field(page)).toHaveValue('Alpha');
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    test(`the picture and Try fit the first screen at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await seedAdminSession(page);
      // #13666 (design ack c86584 B): with the next card's line present.
      const f = newFake();
      f.opensAt[1] = '2026-12-19T23:00:00Z';
      await install(page, f);
      await page.goto(PATH);
      await dismissMobileSidebarIfPresent(page);
      await expect(page.locator('[data-test="christmas-picture"]')).toBeVisible();
      await expect(nextLine(page)).toBeAttached();
      await expect
        .poll(() => tryButton(page).evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight))
        .toBe(true);
    });
  }

  test('the last right word shows the sentence and the cards; a reload stays there', async ({ page }) => {
    await seedAdminSession(page);
    await install(page, newFake(6));
    await page.goto(PATH);
    await dismissMobileSidebarIfPresent(page);
    await expect(cardLine(page)).toHaveText('Card 7 of 7');
    await field(page).fill('golf');
    await tryButton(page).click();
    await expect(page.locator('[data-test="christmas-sentence"]')).toHaveText(SENTENCE);
    // #12780: no message after card 7; the sentence is the reward, and its
    // heading has focus.
    await expect(page.locator('[data-test="christmas-sentence"]')).toBeFocused();
    await expect(status(page)).toHaveCount(0);
    await expect(page.locator('[data-test="christmas-thumb"]')).toHaveCount(7);
    await expect(nextLine(page)).toHaveCount(0);
    // The thumbnails are pictures, not controls.
    await expect(page.locator('[data-test="christmas-finale"]').locator('button, a')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('[data-test="christmas-sentence"]')).toHaveText(SENTENCE);
  });
});

test.describe('/member/personal/christmas/control', () => {
  test('words are masked until Show answers; states read in words', async ({ page }) => {
    await seedAdminSession(page);
    await install(page, newFake(2));
    await page.goto(`${PATH}/control`);
    await dismissMobileSidebarIfPresent(page);
    const row = (n: number) => page.locator(`[data-test="christmas-row-${n}"]`);
    await expect(row(1).locator('[data-test="christmas-row-state"]')).toContainText(/Solved \d{1,2} Nov, \d{2}:\d{2}/);
    await expect(row(3).locator('[data-test="christmas-row-state"]')).toContainText('Current');
    // #12879 (ack c82149): every card after the current one names the current card.
    for (const n of [4, 5, 6, 7]) {
      await expect(row(n).locator('[data-test="christmas-row-state"]')).toHaveText(/^\s*(State: )?Waiting for card 3\s*$/);
    }
    await expect(page.locator('[data-test="christmas-control-table"]')).not.toContainText('Locked');
    await expect(page.locator('[data-test="christmas-control"]')).not.toContainText('Bravo two');
    await expect(page.locator('[data-test="christmas-control"]')).not.toContainText(SENTENCE);
    await page.locator('[data-test="christmas-show-answers"]').getByRole('checkbox').check();
    await expect(row(2).locator('[data-test="christmas-word-text"]')).toHaveText('Bravo two');
    await expect(page.locator('[data-test="christmas-sentence-preview"]')).toHaveText(SENTENCE);
    // The toggle starts off again on every load.
    await page.reload();
    await expect(page.locator('[data-test="christmas-control"]')).not.toContainText('Bravo two');
  });

  test('a refused word keeps its draft; a saved one shows in its row', async ({ page }) => {
    const fake = newFake();
    await seedAdminSession(page);
    await install(page, fake);
    await page.goto(`${PATH}/control`);
    await dismissMobileSidebarIfPresent(page);
    await page.locator('[data-test="christmas-show-answers"]').getByRole('checkbox').check();
    await page.locator('[data-test="christmas-word-edit-4"]').click();
    const input = page.locator('[data-test="christmas-word-input"]');
    await expect(input).toBeFocused();
    // maxlength stops typing at 20, so the over-long word goes in by script.
    await input.evaluate((el: HTMLInputElement) => {
      el.removeAttribute('maxlength');
    });
    await input.fill('An invented word too long');
    await page.locator('[data-test="christmas-word-save"]').click();
    await expect(page.locator('[data-test="christmas-row-4"]')).toContainText('This is too long.');
    await expect(input).toHaveValue('An invented word too long');
    await input.fill('Hotel');
    await page.locator('[data-test="christmas-word-save"]').click();
    await expect(page.locator('[data-test="christmas-row-4"] [data-test="christmas-word-text"]')).toHaveText('Hotel');
    expect(fake.words[3]).toBe('Hotel');
  });

  test('go back names its effect, then the table is redrawn', async ({ page }) => {
    const fake = newFake(4);
    await seedAdminSession(page);
    await install(page, fake);
    await page.goto(`${PATH}/control`);
    await dismissMobileSidebarIfPresent(page);
    await page.locator('[data-test="christmas-go-back-select"]').click();
    await page.getByRole('option', { name: 'Card 3' }).click();
    // #12879: the button names what it will do, tracking the selection.
    await expect(page.locator('[data-test="christmas-go-back"]')).toHaveText('Go back to card 3');
    await page.locator('[data-test="christmas-go-back"]').click();
    await expect(page.getByRole('dialog')).toContainText('Go back to card 3?');
    await expect(page.locator('[data-test="christmas-go-back-effect"]')).toHaveText(
      'Cards 3 to 7 will be locked again and their solved times cleared.',
    );
    await page.locator('[data-test="christmas-go-back-confirm"]').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-test="christmas-row-3"] [data-test="christmas-row-state"]')).toContainText('Current');
    await expect(page.locator('[data-test="christmas-row-4"] [data-test="christmas-row-state"]')).toContainText('Waiting for card 3');
    expect(fake.solved).toBe(2);
  });

  // UX walk AA-3 (#12879, ack c82149): the State column's three waits, as
  // strings, so "Locked" cannot drift back to meaning "not reached".
  test('State names what each card waits for: its time, the current card, or nothing', async ({ page }) => {
    const f = newFake();
    f.opensAt[0] = '2026-12-19T23:00:00Z';
    f.opensAt[2] = '2026-12-21T23:00:00Z';
    await seedAdminSession(page);
    await install(page, f);
    await page.goto(`${PATH}/control`);
    await dismissMobileSidebarIfPresent(page);
    const row = (n: number) => page.locator(`[data-test="christmas-row-${n}"]`);
    const state = (n: number) => row(n).locator('[data-test="christmas-row-state"]');
    const opens = (n: number) => row(n).locator('[data-test="christmas-row-opens"]');

    // The current card before its time: locked, in §3.183 Decision 5's sense.
    await expect(state(1)).toContainText('Locked until Sun 20 Dec, 00:00');
    await expect(opens(1)).toContainText('Sun 20 Dec, 00:00');
    // A later card with a set time names both waits, one per column.
    await expect(state(3)).toContainText('Waiting for card 1');
    await expect(opens(3)).toContainText('Tue 22 Dec, 00:00');
    // A later card with no set time.
    await expect(state(2)).toContainText('Waiting for card 1');
    await expect(opens(2)).toContainText('No set time');

    // Once the current card's time has passed on the server's clock, it is current.
    f.now = '2026-12-20T00:00:00Z';
    await page.reload();
    await expect(state(1)).toContainText('Current');
    await expect(state(1)).not.toContainText('Locked');
  });

  test('an empty picture and an empty word say so, apart from the action that fills them', async ({ page }) => {
    const f = newFake();
    f.noPicture = [5];
    f.words[4] = '';
    await seedAdminSession(page);
    await install(page, f);
    await page.goto(`${PATH}/control`);
    await dismissMobileSidebarIfPresent(page);
    const row = page.locator('[data-test="christmas-row-5"]');
    const none = row.locator('[data-test="christmas-row-no-picture"]');
    const add = row.locator('.replace-label');
    await expect(none).toHaveText('No picture');
    await expect(add).toHaveText('Add picture');
    const a = (await none.boundingBox())!;
    const b = (await add.boundingBox())!;
    // Side by side with a gap, or stacked: never touching on one line.
    expect(b.x >= a.x + a.width + 4 || b.y >= a.y + a.height).toBe(true);
    await expect(row.locator('[data-test="christmas-word-edit-5"]')).toHaveText('Add word');
    await expect(page.locator('[data-test="christmas-word-edit-4"]')).toHaveText('Edit word');
  });
});

test.describe('#12780 the cards open one at a time', () => {
  test('a card before its time shows when it opens and counts down on the server\'s clock, then opens', async ({ page }) => {
    // The browser's clock is a day off: the countdown must run on the server's.
    // Installed a minute early, then paused: the page's time moves only when
    // the test moves it, however slow the host is. Installed at the pause
    // instant itself, the fake clock ran on past it on a loaded host and
    // pauseAt failed with "Cannot fast-forward to the past" (system_3 #13184).
    await page.clock.install({ time: new Date('2026-12-18T08:59:00Z') });
    await page.clock.pauseAt(new Date('2026-12-18T09:00:00Z'));
    await seedAdminSession(page);
    const f = newFake(1);
    f.opensAt[1] = '2026-12-19T23:00:00Z';
    f.now = '2026-12-19T22:58:55Z';
    await install(page, f);
    await page.goto(PATH);

    await expect(cardLine(page)).toHaveText('Card 2 of 7');
    await expect(page.locator('[data-test="christmas-opens-at"]')).toHaveText('Opens on Sun 20 Dec, 00:00');
    const countdown = page.locator('[data-test="christmas-countdown"]');
    await expect(countdown).toHaveText('00:01:05');
    await expect(countdown).toHaveAttribute('role', 'timer');
    await expect(page.locator('[data-test="christmas-picture"]')).toHaveCount(0);
    await expect(field(page)).toHaveCount(0);

    await page.clock.fastForward(5000);
    await expect(countdown).toHaveText('00:01:00');

    // At the time the page asks the server again, and the server opens it.
    f.now = '2026-12-19T23:00:00Z';
    await page.clock.fastForward(61000);
    await expect(page.locator('[data-test="christmas-picture"]')).toBeVisible();
    await expect(field(page)).toBeVisible();
    // #12780: it fades from the countdown on the page's (faked) clock, with
    // no confetti and no message.
    await expect(page.locator('[data-test="christmas-confetti"]')).toHaveCount(0);
    await expect(status(page)).toHaveText('');
    await page.clock.runFor(2000);
    await expect(page.locator('[data-test="christmas-opens"]')).toHaveCount(0);
  });

  test('card 1 can wait too, days away', async ({ page }) => {
    await seedAdminSession(page);
    const f = newFake();
    f.opensAt[0] = '2026-12-18T23:00:00Z';
    f.now = '2026-12-16T18:47:51Z';
    await install(page, f);
    await page.goto(PATH);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(page.locator('[data-test="christmas-opens-at"]')).toHaveText('Opens on Sat 19 Dec, 00:00');
    await expect(page.locator('[data-test="christmas-countdown"]')).toHaveText(/^2 days 04:12:0\d$/);
  });

  test('Control shows each card\'s time, fills one a day from a date, and saves all seven at once', async ({ page }) => {
    await seedAdminSession(page);
    const f = newFake();
    f.opensAt[1] = '2026-12-19T23:00:00Z';
    await install(page, f);
    await page.goto(`${PATH}/control`);

    const opens = page.locator('[data-test="christmas-row-opens"]');
    await expect(opens.nth(0)).toContainText('No set time');
    await expect(opens.nth(1)).toContainText('Sun 20 Dec, 00:00');

    await page.locator('[data-test="christmas-opens-edit"]').click();
    await expect(page.locator('.opens-edit .hint')).toHaveText('Berlin time. Leave a card empty and it opens as soon as the card before it is solved.');
    await expect(page.locator('[data-test="christmas-opens-input-2"]')).toHaveValue('2026-12-20T00:00');
    await page.locator('[data-test="christmas-opens-fill-from"]').fill('2026-12-19');
    await page.locator('[data-test="christmas-opens-fill"]').click();
    for (let n = 1; n <= 7; n++) {
      await expect(page.locator(`[data-test="christmas-opens-input-${n}"]`)).toHaveValue(`2026-12-${18 + n}T00:00`);
    }
    await page.locator('[data-test="christmas-opens-input-1"]').fill('');
    await page.locator('[data-test="christmas-opens-save"]').click();

    await expect(page.locator('[data-test="christmas-opens-save"]')).toHaveCount(0);
    expect(f.opensPuts).toEqual([
      { opens_at: [null, ...[19, 20, 21, 22, 23, 24].map((d) => `2026-12-${d}T23:00:00Z`)] },
    ]);
    await expect(opens.nth(0)).toContainText('No set time');
    await expect(opens.nth(6)).toContainText('Fri 25 Dec, 00:00');
  });
});

/** #13666 (design ack c86584 1): under an open card, when the next card
 *  opens, counting down on the server's clock. */
test.describe("#13666 the next card's opening time", () => {
  test('under an open card it names the next card, its time and a countdown; at zero it says the card has opened', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-18T08:59:00Z') });
    await page.clock.pauseAt(new Date('2026-12-18T09:00:00Z'));
    await seedTrustedSessionAs(page, 'vinoly');
    const f = newFake();
    f.opensAt[1] = '2026-12-19T23:00:00Z';
    f.now = '2026-12-19T22:58:55Z';
    let plays = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/christmas/play')) plays += 1;
    });
    await install(page, f);
    await page.goto(PATH);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(nextLine(page)).toHaveText('Card 2 opens on Sun 20 Dec, 00:00, in 00:01:05');
    const countdown = page.locator('[data-test="christmas-next-countdown"]');
    await expect(countdown).toHaveAttribute('role', 'timer');
    await expect(countdown).toHaveAttribute('aria-live', 'off');
    expect(await countdown.evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toBe('tabular-nums');
    // It sits below the status line, which keeps its height.
    const statusBox = (await status(page).boundingBox())!;
    const lineBox = (await nextLine(page).boundingBox())!;
    expect(lineBox.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height);

    await page.clock.fastForward(5000);
    await expect(countdown).toHaveText('00:01:00');
    const asked = plays;
    await page.clock.fastForward(61000);
    await expect(nextLine(page)).toHaveText('Card 2 has opened.');
    await expect(nextLine(page)).not.toContainText('Opening');
    // Nothing changes on this page then: card 1 is still the one in play.
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    expect(plays).toBe(asked);
  });

  test('a wrong word does not move it', async ({ page }) => {
    await seedTrustedSessionAs(page, 'vinoly');
    const f = newFake();
    f.opensAt[1] = '2026-12-19T23:00:00Z';
    await install(page, f);
    await page.goto(PATH);
    await expect(nextLine(page)).toContainText('Card 2 opens on Sun 20 Dec, 00:00, in ');
    const before = (await nextLine(page).boundingBox())!.y;
    await field(page).fill('Bravo');
    await tryButton(page).click();
    await expect(status(page)).toHaveText('Not this one. Try again.');
    expect((await nextLine(page).boundingBox())!.y).toBe(before);
  });

  test('not under a locked card, which has its own countdown', async ({ page }) => {
    await seedTrustedSessionAs(page, 'vinoly');
    const f = newFake(1);
    f.opensAt[1] = '2026-12-19T23:00:00Z';
    f.opensAt[2] = '2026-12-20T23:00:00Z';
    await install(page, f);
    await page.goto(PATH);
    await expect(cardLine(page)).toHaveText('Card 2 of 7');
    await expect(page.locator('[data-test="christmas-countdown"]')).toBeVisible();
    await expect(nextLine(page)).toHaveCount(0);
  });

  test("not during a right word's sequence; it comes back with the new card's", async ({ page }) => {
    await seedTrustedSessionAs(page, 'vinoly');
    const f = newFake();
    f.now = '2026-12-19T12:00:00Z';
    f.opensAt[1] = '2026-12-19T13:00:00Z';
    f.opensAt[2] = '2026-12-20T23:00:00Z';
    await install(page, f);
    await page.goto(PATH);
    await expect(nextLine(page)).toContainText('Card 2 opens on Sat 19 Dec, 14:00, in ');

    let release = () => {};
    f.playHold = new Promise<void>((r) => (release = r));
    // Card 2 has opened by the time the server answers.
    f.now = '2026-12-19T13:30:00Z';
    await field(page).fill('Alpha');
    await tryButton(page).click();
    await expect(status(page)).toHaveText('Right! On to card 2.');
    await expect(nextLine(page)).toHaveCount(0);
    release();
    await expect(cardLine(page)).toHaveText('Card 2 of 7');
    await expect(cardLine(page)).toBeFocused();
    await expect(nextLine(page)).toContainText('Card 3 opens on Mon 21 Dec, 00:00, in ');
  });
});

/** #12780, design c79778 and c79810: the right word's sequence, and the
 *  pictures inverted onto the dark card in both themes. */
const picture = (page: Page) => page.locator('[data-test="christmas-picture"]');
const leaving = (page: Page) => page.locator('[data-test="christmas-picture-leaving"]');
const confetti = (page: Page) => page.locator('[data-test="christmas-confetti"] i');

// `el`'s computed background against the card token, both resolved by the page.
const onCard = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--surface-card)';
    document.body.appendChild(probe);
    const want = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { got: getComputedStyle(el).backgroundColor, want, isolation: getComputedStyle(el).isolation };
  });

test.describe('#12780 a right word, then the next card', () => {
  test('the field waits, confetti falls over the solved picture, the message names the next card, then the pictures cross-fade', async ({ page }) => {
    await seedAdminSession(page);
    const f = newFake();
    await install(page, f);
    await page.goto(PATH);
    await expect(picture(page)).toBeVisible();

    // The server's next state is held, so the solved card stays however long
    // the checks below take.
    let release = () => {};
    f.playHold = new Promise<void>((r) => (release = r));
    await field(page).fill('Alpha');
    await tryButton(page).click();
    await expect(status(page)).toHaveText('Right! On to card 2.');
    await expect(page.locator('[data-test="christmas-word"] input, input[data-test="christmas-word"]').first()).toBeDisabled();
    await expect(tryButton(page)).toBeDisabled();
    const pieces = await confetti(page).count();
    expect(pieces).toBeGreaterThanOrEqual(40);
    expect(pieces).toBeLessThanOrEqual(60);
    // Confetti stays inside the box, and nothing is clickable through it.
    const layer = page.locator('[data-test="christmas-confetti"]');
    await expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(await layer.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
    // The solved card stays until the next one is there.
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(picture(page)).toBeVisible();
    f.playHold = null;
    release();

    // Mid-fade: both pictures, each fading itself, directly in the box.
    await expect(leaving(page)).toHaveCount(1);
    await expect(cardLine(page)).toHaveText('Card 2 of 7');
    const parents = await page.locator('.picture-box > img').count();
    expect(parents).toBe(2);
    expect(await leaving(page).evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('1.2s');

    await expect(leaving(page)).toHaveCount(0);
    await expect(cardLine(page)).toBeFocused();
    await expect(field(page)).toHaveValue('');
    await expect(tryButton(page)).toBeEnabled();
    await expect(confetti(page)).toHaveCount(0);
    await expect(status(page)).toHaveText('Right! On to card 2.');

    // The next Try clears it.
    await field(page).fill('nope');
    await tryButton(page).click();
    await expect(status(page)).toHaveText('Not this one. Try again.');
  });

  test('under reduced motion: no confetti, no fade, and the message stays', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedAdminSession(page);
    await install(page, newFake());
    await page.goto(PATH);
    await expect(picture(page)).toBeVisible();
    await field(page).fill('Alpha');
    await tryButton(page).click();
    await expect(cardLine(page)).toHaveText('Card 2 of 7');
    await expect(cardLine(page)).toBeFocused();
    await expect(status(page)).toHaveText('Right! On to card 2.');
    await expect(page.locator('[data-test="christmas-confetti"]')).toHaveCount(0);
    await expect(leaving(page)).toHaveCount(0);
  });

  test('a slow next picture: at most 3s on the solved one, then the box\'s own loading state', async ({ page }) => {
    await seedAdminSession(page);
    const f = newFake();
    await install(page, f);
    await page.goto(PATH);
    await expect(picture(page)).toBeVisible();
    f.pictureDelay = 6000;
    await field(page).fill('Alpha');
    const tried = Date.now();
    await tryButton(page).click();
    await expect(cardLine(page)).toHaveText('Card 2 of 7', { timeout: 5000 });
    expect(Date.now() - tried).toBeGreaterThan(2500);
    await expect(page.locator('.picture-box').getByText('Loading the picture…')).toBeVisible();
    await expect(cardLine(page)).toBeFocused();
    await expect(picture(page)).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.picture-box').getByText('Loading the picture…')).toHaveCount(0);
  });

  test('a next card not open yet: the fade goes into the locked box, with no field', async ({ page }) => {
    await seedAdminSession(page);
    const f = newFake();
    f.opensAt[1] = '2026-12-02T23:00:00Z';
    await install(page, f);
    await page.goto(PATH);
    await expect(picture(page)).toBeVisible();
    await field(page).fill('Alpha');
    await tryButton(page).click();
    await expect(page.locator('[data-test="christmas-opens"]')).toBeVisible();
    await expect(page.locator('[data-test="christmas-opens-at"]')).toHaveText('Opens on Thu 3 Dec, 00:00');
    await expect(leaving(page)).toHaveCount(0);
    await expect(cardLine(page)).toHaveText('Card 2 of 7');
    await expect(cardLine(page)).toBeFocused();
    await expect(field(page)).toHaveCount(0);
    await expect(status(page)).toHaveText('Right! On to card 2.');
    // The locked box is the same dark card as a picture's.
    const box = await onCard(page, '.picture-box');
    expect(box.got).toBe(box.want);
  });
});

test.describe('#12780 the pictures are drawn inverted on the dark card', () => {
  for (const theme of ['light', 'dark']) {
    test(`Play's box and the final thumbnails, ${theme} theme`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await seedAdminSession(page);
      const f = newFake();
      await install(page, f);
      await page.goto(PATH);
      await expect(picture(page)).toBeVisible();
      const box = await onCard(page, '.picture-box');
      expect(box.got).toBe(box.want);
      expect(box.isolation).toBe('isolate');
      const img = await picture(page).evaluate((el) => ({ filter: getComputedStyle(el).filter, blend: getComputedStyle(el).mixBlendMode }));
      expect(img).toEqual({ filter: 'invert(1) hue-rotate(180deg)', blend: 'screen' });

      f.solved = 7;
      await page.reload();
      await expect(page.locator('[data-test="christmas-thumb"]')).toHaveCount(7);
      const thumb = await onCard(page, '.thumb');
      expect(thumb.got).toBe(thumb.want);
      expect(thumb.isolation).toBe('isolate');
      expect(await page.locator('[data-test="christmas-thumb"]').first().evaluate((el) => getComputedStyle(el).filter)).toBe('invert(1) hue-rotate(180deg)');
    });
  }

  test('Control keeps the original and shows it as Play does beside it', async ({ page }) => {
    await seedAdminSession(page);
    await install(page, newFake());
    await page.goto(`${PATH}/control`);
    const row = page.locator('[data-test="christmas-row-1"]');
    const original = row.locator('[data-test="christmas-row-thumb"]');
    await expect(original).toBeVisible();
    expect(await original.evaluate((el) => getComputedStyle(el).filter)).toBe('none');
    const preview = row.locator('[data-test="christmas-row-preview"]');
    await expect(preview).toContainText('As Play shows it');
    expect(await preview.locator('img').evaluate((el) => getComputedStyle(el).filter)).toBe('invert(1) hue-rotate(180deg)');
    // The dark frame hugs the picture: no strip beside it out to the caption's width.
    const frame = await preview.locator('.as-play-frame').boundingBox();
    const img = await preview.locator('img').boundingBox();
    expect(frame && img && frame.width - img.width).toBeLessThanOrEqual(2);
  });
});

/** system_3 #12811: Control's eight time fields are the design system's date
 *  field. Each box is 34px, each label names its input, and the inputs take
 *  the theme's color-scheme, so the browser's calendar button follows it. */
test.describe('#12811 Control\'s times are the shared date field', () => {
  for (const width of [390, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`their shape at ${width}px, ${theme} theme`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
        await page.emulateMedia({ colorScheme: theme });
        await seedAdminSession(page);
        await install(page, newFake());
        await page.goto(`${PATH}/control`);
        await dismissMobileSidebarIfPresent(page);
        await page.locator('[data-test="christmas-opens-edit"]').click();

        const fields: Array<[string, string]> = [['One a day from', 'date']];
        for (let n = 1; n <= 7; n++) fields.push([`Card ${n} opens`, 'datetime-local']);
        const found: string[] = [];
        for (const [label, type] of fields) {
          const input = page.getByLabel(label, { exact: true });
          if ((await input.count()) !== 1) {
            found.push(`${label}: ${await input.count()} elements`);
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
        expect(found).toEqual([]);
      });
    }
  }
});

test.describe("#13677 a card that isn't set up yet", () => {
  // Card 1 is open but has no picture, so the server calls it not ready.
  const unset = () => {
    const f = newFake();
    f.noPicture = [1];
    return f;
  };
  const line = (page: Page) => page.locator('[data-test="christmas-not-ready"]');

  test('the player is told it is not ready, and not sent to Control, which ze does not have', async ({ page }) => {
    await seedTrustedSessionAs(page, 'vinoly');
    await install(page, unset());
    await page.goto(PATH);
    await dismissMobileSidebarIfPresent(page);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(line(page)).toHaveText("This card isn't ready yet.");
    // Design ack c86896 3: nothing anywhere on the player's Play names Control.
    await expect(page.locator('[data-test="christmas-panel-play"]')).not.toContainText('Control');
    await expect(field(page)).toHaveCount(0);
  });

  test('the admin is still told to set it up on Control', async ({ page }) => {
    await seedAdminSession(page);
    await install(page, unset());
    await page.goto(PATH);
    await dismissMobileSidebarIfPresent(page);
    await expect(cardLine(page)).toHaveText('Card 1 of 7');
    await expect(line(page)).toHaveText("This card isn't set up yet. Add its picture and its word on Control.");
    await expect(field(page)).toHaveCount(0);
  });
});
