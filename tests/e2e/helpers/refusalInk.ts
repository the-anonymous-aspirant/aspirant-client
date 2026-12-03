import { expect, type Locator } from '@playwright/test';

/**
 * system_3 #12299: a refusal line reads at 4.5:1 or better on the ground it
 * stands on, in both themes (D9, §3.138 Decision 5). The line is measured where
 * it renders: its computed ink against the first opaque background behind it,
 * with any alpha composited. The theme is flipped in place through
 * `data-theme` on <html> (src/theme.js), so the refusal is triggered once.
 *
 * Chromium may serialise an ink as `color(srgb …)` (a color-mix), so every
 * value is read as sRGB channels 0..1 with its alpha.
 */
export async function expectRefusalReads(line: Locator, label: string): Promise<void> {
  await expect(line, `${label}: the refusal line is shown`).toBeVisible();
  await expect(line, `${label}: it carries the shared class`).toHaveClass(/\brefusal\b/);
  await expectInkReads(line, label);
}

/** The measurement alone: any text, in both themes, at 4.5:1 or better.
 *  The page's theme is put back afterwards. */
export async function expectInkReads(line: Locator, label: string): Promise<void> {
  await expect(line, `${label}: shown`).toBeVisible();
  const before = await line.evaluate(() => document.documentElement.getAttribute('data-theme'));
  for (const theme of ['light', 'dark'] as const) {
    const m = await line.evaluate(async (el, t) => {
      // A theme flip starts colour transitions, and a colour read mid-flight
      // comes back interpolated (as oklab()); the resting ink is what is
      // measured, so transitions are off while it is read.
      let still = document.getElementById('refusal-ink-still');
      if (!still) {
        still = document.createElement('style');
        still.id = 'refusal-ink-still';
        still.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
        document.head.append(still);
      }
      document.documentElement.setAttribute('data-theme', t);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const parse = (css: string): number[] => {
        const nums = (css.match(/-?[\d.]+(e-?\d+)?/g) ?? []).map(Number);
        if (css.startsWith('color(srgb')) return [nums[0], nums[1], nums[2], nums[3] ?? 1];
        if (css.startsWith('rgb')) return [nums[0] / 255, nums[1] / 255, nums[2] / 255, nums[3] ?? 1];
        throw new Error(`refusalInk: cannot read the colour ${css}`);
      };
      const over = (top: number[], under: number[]) =>
        [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
      // The ground: backgrounds from the line outward, composited, until one
      // is opaque.
      const layers: number[][] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const bg = parse(getComputedStyle(n).backgroundColor);
        if (bg[3] > 0) layers.push(bg);
        if (bg[3] >= 0.999) break;
      }
      let ground = [1, 1, 1, 1];
      for (const layer of layers.reverse()) ground = over(layer, ground);
      const ink = over(parse(getComputedStyle(el).color), ground);
      const lum = (c: number[]) => {
        const [r, g, b] = c.slice(0, 3).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [hi, lo] = [lum(ink), lum(ground)].sort((a, b) => b - a);
      return {
        ratio: (hi + 0.05) / (lo + 0.05),
        ink: getComputedStyle(el).color,
        ground: ground.slice(0, 3).map((v) => Math.round(v * 255)).join(','),
      };
    }, theme);
    expect(m.ratio, `${label}, ${theme}: ${m.ink} on rgb(${m.ground})`).toBeGreaterThanOrEqual(4.5);
  }
  await line.evaluate((_, t) => {
    document.getElementById('refusal-ink-still')?.remove();
    if (t === null) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
  }, before);
}
