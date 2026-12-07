import { expect, type Locator, type Page } from '@playwright/test';

/** Two real presses at one point, `gapMs` apart (system_3 #12313): a double
 *  tap on a phone, a double click at a desk. Both land at the centre of
 *  `target` as it stood before the first press, as a hand's do, whatever the
 *  first press puts there. Returns the gap between the two presses' own
 *  event stamps, which the caller asserts is under the 600 ms the armed
 *  button stays deaf, so a slow box cannot pass the test by spacing them. */
export async function pressTwice(page: Page, target: Locator, gapMs = 120): Promise<number> {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.evaluate(() => {
    const w = window as any;
    w.__presses = [];
    if (!w.__pressWatch) {
      w.__pressWatch = true;
      document.addEventListener('click', (e) => w.__presses.push(e.timeStamp), true);
    }
  });
  const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  const press = () => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await press();
  await page.waitForTimeout(gapMs);
  await press();
  const stamps: number[] = await page.evaluate(() => (window as any).__presses);
  expect(stamps.length, 'both presses reached the page').toBeGreaterThanOrEqual(2);
  return stamps[1] - stamps[0];
}

/** Long enough after a button armed for a press to be answered. */
export const pastDeaf = (page: Page) => page.waitForTimeout(700);
