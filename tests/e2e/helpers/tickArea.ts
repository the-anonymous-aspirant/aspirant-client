import { expect, type Locator, type Page } from '@playwright/test';

/** A bare tick box's 44x44 area on a phone (system_3 #12287 ruling 8): the
 *  box's label is at least 44x44 and holds the box, a tap at each corner of
 *  it toggles the box, and no dialog opens or closes. `row` holds one
 *  AspCheckbox. Returns the area and the box, for a caller's own checks. */
export async function expectTickArea(page: Page, row: Locator) {
  const area = row.locator('label.checkbox').first();
  const box = area.locator('input[type="checkbox"]');
  await area.scrollIntoViewIfNeeded();
  const a = (await area.boundingBox())!;
  const b = (await box.boundingBox())!;
  expect(a.width, 'the area is 44px wide').toBeGreaterThanOrEqual(44);
  expect(a.height, 'the area is 44px tall').toBeGreaterThanOrEqual(44);
  expect(b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height, 'the box is inside its area').toBe(true);
  const dialogs = await page.getByRole('dialog').count();
  for (const [dx, dy] of [[1, 1], [a.width - 1, 1], [1, a.height - 1], [a.width - 1, a.height - 1]]) {
    const was = await box.isChecked();
    await page.mouse.click(a.x + dx, a.y + dy);
    await expect(box, `a tap at ${dx},${dy} of the area`).toBeChecked({ checked: !was });
    await expect(page.getByRole('dialog')).toHaveCount(dialogs);
  }
  return { area: a, box: b };
}
