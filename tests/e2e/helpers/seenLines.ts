import type { Locator } from '@playwright/test';

// Shared by the dot-join specs (system_3 #14324, #14406).
// The line as the reader sees it: each visual line's visible characters,
// left to right. A character outside an ancestor's inline clip (a
// dot-join's hung dot) is not seen.
export const seenLines = (loc: Locator): Promise<string[]> =>
  loc.evaluate((el) => {
    let left = -Infinity;
    let right = Infinity;
    for (let n: HTMLElement | null = el as HTMLElement; n; n = n.parentElement) {
      if (getComputedStyle(n).overflowX === 'visible') continue;
      const r = n.getBoundingClientRect();
      left = Math.max(left, r.left);
      right = Math.min(right, r.right);
    }
    const chars: { c: string; top: number; left: number }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent || '';
      for (let i = 0; i < t.length; i += 1) {
        if (!t[i].trim()) continue;
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const box = [...range.getClientRects()].find((x) => x.width > 0);
        if (!box || box.right <= left + 1 || box.left >= right - 1) continue;
        chars.push({ c: t[i], top: box.top, left: box.left });
      }
    }
    const lines: { top: number; chars: typeof chars }[] = [];
    for (const ch of chars) {
      let line = lines.find((l) => Math.abs(l.top - ch.top) < 4);
      if (!line) lines.push((line = { top: ch.top, chars: [] }));
      line.chars.push(ch);
    }
    return lines
      .sort((x, y) => x.top - y.top)
      .map((l) => l.chars.sort((x, y) => x.left - y.left).map((x) => x.c).join(''));
  });

// The step from each seen visual line to the next, in line-heights (system_3
// #14417). Two facts on two lines are one line-height apart; a step near 2
// is a line with nothing seen on it, such as a lone clipped dot.
export const seenLineSteps = (loc: Locator): Promise<number[]> =>
  loc.evaluate((el) => {
    let left = -Infinity;
    let right = Infinity;
    for (let n: HTMLElement | null = el as HTMLElement; n; n = n.parentElement) {
      if (getComputedStyle(n).overflowX === 'visible') continue;
      const r = n.getBoundingClientRect();
      left = Math.max(left, r.left);
      right = Math.min(right, r.right);
    }
    const tops: number[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent || '';
      for (let i = 0; i < t.length; i += 1) {
        if (!t[i].trim()) continue;
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const box = [...range.getClientRects()].find((x) => x.width > 0);
        if (!box || box.right <= left + 1 || box.left >= right - 1) continue;
        if (!tops.some((top) => Math.abs(top - box.top) < 4)) tops.push(box.top);
      }
    }
    const lh = parseFloat(getComputedStyle(el).lineHeight);
    tops.sort((x, y) => x - y);
    return tops.slice(1).map((top, i) => Math.round(((top - tops[i]) / lh) * 100) / 100);
  });
