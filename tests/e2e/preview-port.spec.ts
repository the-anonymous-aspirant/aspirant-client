import { test, expect } from '@playwright/test';
import { previewPortForHash, previewPortForName, UNSAFE_PREVIEW_PORTS } from './helpers/previewPort';

// system_3 #13315: a worktree whose name hashed to 5060 or 5061 failed every
// test with net::ERR_UNSAFE_PORT. No page is opened here.

test('#13315 the worktree name seen on 5060 gets a port Chromium loads', () => {
  const port = previewPortForName('aspirant-client-main-940b651');
  expect(UNSAFE_PREVIEW_PORTS).not.toContain(port);
  expect(port).toBeGreaterThanOrEqual(4174);
  expect(port).toBeLessThanOrEqual(5173);
});

test('#13315 no hash lands on a refused port, and the 998 others are all used', () => {
  const seen = new Set<number>();
  for (let h = 0; h < 2000; h++) {
    const port = previewPortForHash(h);
    expect(UNSAFE_PREVIEW_PORTS).not.toContain(port);
    expect(port).toBeGreaterThanOrEqual(4174);
    expect(port).toBeLessThanOrEqual(5173);
    seen.add(port);
  }
  expect(seen.size).toBe(998);
  expect(seen.has(5059) && seen.has(5062)).toBe(true);
});
