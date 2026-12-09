import { expect, test, type Locator, type Page } from '@playwright/test';

/** Two real presses at one point, `gapMs` apart (system_3 #12313): a double
 *  tap on a phone, a double click at a desk. Both land at the centre of
 *  `target` as it stood before the first press, as a hand's do, whatever the
 *  first press puts there.
 *
 *  On Chromium the two presses carry their own times, `gapMs` apart, as the
 *  system stamps a real double click however busy the page is: the page's
 *  `event.timeStamp` reads them (checked on this box: two presses sent 400 ms
 *  apart with stamps 120 ms apart read 120.0). The stamps are set a moment
 *  in the past: Chromium puts a stamp still in the future at the moment the
 *  press arrives, and a busy box then spaced them past 600 ms. Elsewhere they
 *  are sent
 *  `gapMs` apart. Either way the gap the page saw is returned, and the caller
 *  asserts it is under the 600 ms the armed button stays deaf, so a slow box
 *  cannot pass the test by spacing them. */
export async function pressTwice(page: Page, target: Locator, gapMs = 120): Promise<number> {
  const stamps = await pressSeries(page, target, [0, gapMs]);
  return stamps[1] - stamps[0];
}

/** Presses at one point at each of `offsetsMs` after the first, as
 *  pressTwice sends them. Returns the times the page saw. */
export async function pressSeries(
  page: Page,
  target: Locator,
  offsetsMs: number[]
): Promise<number[]> {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.evaluate(() => {
    const w = window as any;
    w.__presses = [];
    w.__pressClicks = [];
    if (!w.__pressWatch) {
      w.__pressWatch = true;
      document.addEventListener('pointerdown', (e) => w.__presses.push(e.timeStamp), true);
      document.addEventListener('click', (e) => w.__pressClicks.push(e.timeStamp), true);
    }
  });
  const chromium = page.context().browser()?.browserType().name() === 'chromium';
  if (chromium) {
    const cdp = await page.context().newCDPSession(page);
    const t0 = (Date.now() - Math.max(...offsetsMs) - 1000) / 1000;
    for (const [i, offset] of offsetsMs.entries()) {
      const count = Math.min(i + 1, 3);
      const at = offset / 1000;
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        clickCount: count,
        timestamp: t0 + at,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        clickCount: count,
        timestamp: t0 + at + 0.03,
      });
    }
    await cdp.detach();
  } else {
    const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    const press = () => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    let last = 0;
    for (const offset of offsetsMs) {
      await page.waitForTimeout(Math.max(0, offset - last));
      last = offset;
      await press();
    }
  }
  const stamps: number[] = await page.evaluate(() => (window as any).__presses);
  const clicks: number[] = await page.evaluate(() => (window as any).__pressClicks);
  expect(stamps.length, 'every press reached the page').toBe(offsetsMs.length);
  // Without press times a loaded box can space the presses past the 600 ms
  // an armed button waits. They are then no double tap, and the test proves
  // nothing either way, so it says so instead of passing or failing.
  //
  // The armed button times the clicks, not the pointerdowns (armedPress.js
  // reads the event it is handed). On WebKit a tap's click is stamped when the
  // page makes it, so a busy box can space the clicks past 600 ms while the
  // pointerdowns stayed close: the button then rightly answers, and the test
  // would fail on a pair that was no double tap (system_3 #13719: pointerdowns
  // 183 ms apart, clicks 824 ms). Either spread reaching 600 ms skips.
  const spreadOf = (s: number[]) => s[s.length - 1] - s[0];
  const spread = spreadOf(stamps);
  const clickSpread = clicks.length === offsetsMs.length ? spreadOf(clicks) : 0;
  const meant = offsetsMs[offsetsMs.length - 1] - offsetsMs[0];
  test.skip(
    chromium === false && meant < 600 && (spread >= 600 || clickSpread >= 600),
    `the presses arrived ${Math.round(spread)} ms apart and their clicks ${Math.round(clickSpread)} ms apart on a busy box, which is no double tap; Chromium sends them with their own times`
  );
  return stamps;
}

/** Long enough after a button armed for a press to be answered. */
export const pastDeaf = (page: Page) => page.waitForTimeout(700);

/** Stop the page's clock, for a wait that starts when a button appears and
 *  is timed on `performance.now()` (the twin question, "Discard changes").
 *  Call it before the press that makes the button appear: from then on a
 *  press is too soon however slow the box, and `page.clock.runFor(700)` lets
 *  one through. Needs `page.clock.install()` before the page loads. The stop
 *  lands a second ahead of the running clock, so it is never in its past. */
export async function stopClock(page: Page): Promise<void> {
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1000);
}
