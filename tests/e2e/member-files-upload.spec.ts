import { test, expect, type Page, type Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { seedTrustedSession, dismissMobileSidebarIfPresent } from './helpers/mockBackend';

/**
 * system_3 #15417: the Files area sends a file of any size as parts to the
 * server's upload-session API, because one request stops at 25 MB (nginx) and
 * 100 MB (Cloudflare). The API is routed here and every part the browser sends
 * is recorded, so the spec checks the bytes it would have stored: the parts,
 * put together at their offsets, must hash to the file that was chosen. A
 * client that sliced at the wrong offset, dropped a retried part or cut the
 * last one short would fail that, where comparing with the server's own hash
 * would not.
 *
 * Playwright's WebKit does not expose a Blob request body to a route handler
 * (postDataBuffer() is null; a typed-array body does come through, probed
 * 2027-01-01). The parts are Blob slices, so on WebKit the byte checks cannot
 * run: there the spec still checks the parts' order, count and completion, and
 * says so in an annotation. On Chromium the bodies are required.
 */

const MiB = 1024 * 1024;
// The client slices at whatever part_size the server names, so the routed API
// names 1 MiB, not the server's 16 MiB: the same three parts with a short last
// one, in a fraction of the bytes a loaded host must route. A real 16 MiB part
// through the nginx location is scripts/upload-cap-probe.sh's check.
const PART = 1 * MiB;
const ID = '0123456789abcdef0123456789abcdef';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function synthetic(size: number): Buffer {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4) b.writeUInt32LE((i * 2654435761) >>> 0, i);
  return b;
}

const json = (status: number, body: unknown) => (route: Route) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

type Session = {
  opened: unknown[];
  parts: { n: number; body: Buffer | null }[];
  completed: number;
  aborted: number;
};

// Routes the session API. failPartOnce: a part number whose first PUT answers
// 500. openAnswer / completeAnswer replace the success answers.
async function routeUploads(
  page: Page,
  file: Buffer,
  opts: { failPartOnce?: number; openAnswer?: [number, unknown]; completeAnswer?: [number, unknown] } = {},
): Promise<Session> {
  const s: Session = { opened: [], parts: [], completed: 0, aborted: 0 };
  let failed = false;
  await page.route(/\/api\/files\/usage/, json(200, { status: 'success', data: {} }));
  await page.route(/\/api\/files\/(shared\/)?list/, json(200, {
    status: 'success',
    data: [{ name: 'clip.mp4', size: 10, is_dir: false, mod_time: '2027-01-01T00:00:00Z' }],
  }));
  await page.route(/\/api\/files\/uploads(\/.*)?$/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST' && url.pathname === '/api/files/uploads') {
      s.opened.push(req.postDataJSON());
      if (opts.openAnswer) return json(...opts.openAnswer)(route);
      const parts = Math.ceil(file.length / PART);
      return json(200, { status: 'success', data: { id: ID, part_size: PART, parts } })(route);
    }
    const part = url.pathname.match(/\/parts\/(\d+)$/);
    if (req.method() === 'PUT' && part) {
      const n = Number(part[1]);
      if (n === opts.failPartOnce && !failed) {
        failed = true;
        return json(500, { error: { code: 'INTERNAL', message: 'boom' } })(route);
      }
      s.parts.push({ n, body: req.postDataBuffer() });
      return json(200, { status: 'success', data: { part: n } })(route);
    }
    if (req.method() === 'POST' && url.pathname.endsWith('/complete')) {
      s.completed++;
      if (opts.completeAnswer) return json(...opts.completeAnswer)(route);
      return json(200, { status: 'success', data: { sha256: sha256(file), size: file.length, filename: 'clip.mp4' } })(route);
    }
    if (req.method() === 'DELETE') {
      s.aborted++;
      return json(200, { status: 'success' })(route);
    }
    return route.abort();
  });
  return s;
}

// The bytes the server would hold: each recorded part at its offset, the
// last PUT of a number winning, as the server's WriteAt does.
function assembled(s: Session, size: number): Buffer {
  const out = Buffer.alloc(size);
  for (const p of s.parts) p.body!.copy(out, p.n * PART);
  return out;
}

// Whether the byte checks can run in this engine (see the header); false only
// on WebKit, and only when it withheld every part's body.
function bodiesVisible(s: Session, browserName: string): boolean {
  if (s.parts.every((p) => p.body !== null)) return true;
  expect(browserName, 'only WebKit withholds a Blob body from a route').toBe('webkit');
  expect(s.parts.every((p) => p.body === null), 'WebKit withholds every part body or none').toBe(true);
  test.info().annotations.push({ type: 'skipped-check', description: 'byte identity: WebKit exposes no Blob request body to a route' });
  return false;
}

async function chooseAndUpload(page: Page, file: Buffer, name = 'clip.mp4') {
  await page.goto('/member/shared/files');
  await dismissMobileSidebarIfPresent(page);
  await page.locator('#file-input').setInputFiles({ name, mimeType: 'video/mp4', buffer: file });
  await page.locator('[data-test="files-upload"]').click();
}

test.describe('Files area: uploads in parts (system_3 #15417)', () => {
  test.beforeEach(async ({ page }) => { await seedTrustedSession(page); });

  test('a file of 2.5 parts goes as three parts in order, then complete, and shows the sha256', async ({ page, browserName }) => {
    const file = synthetic(2.5 * MiB);
    const s = await routeUploads(page, file);
    await chooseAndUpload(page, file);

    const results = page.locator('[data-test="files-upload-results"]');
    await expect(results).toContainText(sha256(file), { timeout: 60_000 });
    await expect(results).toContainText('clip.mp4');
    expect(s.opened).toEqual([{ scope: 'my', path: '', filename: 'clip.mp4', size: file.length }]);
    expect(s.parts.map((p) => p.n)).toEqual([0, 1, 2]);
    if (bodiesVisible(s, browserName)) {
      expect(s.parts.map((p) => p.body!.length)).toEqual([PART, PART, 0.5 * MiB]);
      expect(sha256(assembled(s, file.length)), 'the parts put together are the chosen file').toBe(sha256(file));
    }
    expect(s.completed).toBe(1);
    expect(s.aborted).toBe(0);
  });

  test('a part that fails once is sent again and the upload completes', async ({ page, browserName }) => {
    const file = synthetic(1.5 * MiB);
    const s = await routeUploads(page, file, { failPartOnce: 1 });
    await chooseAndUpload(page, file);

    await expect(page.locator('[data-test="files-upload-results"]')).toContainText(sha256(file), { timeout: 60_000 });
    expect(s.parts.map((p) => p.n)).toEqual([0, 1]);
    if (bodiesVisible(s, browserName)) {
      expect(sha256(assembled(s, file.length)), 'the retried part carries the same bytes').toBe(sha256(file));
    }
    await expect(page.locator('[data-test="files-upload-failures"]')).toHaveCount(0);
  });

  test('a quota refusal shows the server\'s reason and sends no part', async ({ page }) => {
    const file = synthetic(1 * MiB);
    const s = await routeUploads(page, file, {
      openAnswer: [400, { error: { code: 'BAD_REQUEST', message: 'Storage limit exceeded (50 GB)' } }],
    });
    await chooseAndUpload(page, file);

    await expect(page.locator('[data-test="files-upload-failures"]'))
      .toHaveText('clip.mp4: Storage limit exceeded (50 GB)');
    expect(s.parts).toHaveLength(0);
    await expect(page.locator('[data-test="files-upload-results"]')).toHaveCount(0);
  });

  test('a name taken at complete shows the reason and abandons the session', async ({ page }) => {
    const file = synthetic(2 * MiB);
    const msg = 'A file of that name is already there; rename it or delete the old one first';
    const s = await routeUploads(page, file, { completeAnswer: [409, { error: { code: 'CONFLICT', message: msg } }] });
    await chooseAndUpload(page, file);

    await expect(page.locator('[data-test="files-upload-failures"]')).toHaveText(`clip.mp4: ${msg}`);
    await expect.poll(() => s.aborted).toBe(1);
  });

  test('download is a link the browser follows, not a fetch into memory', async ({ page }) => {
    const s = await routeUploads(page, Buffer.alloc(0));
    const fetched: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/api/files/download/')) fetched.push(r.url()); });
    await page.goto('/member/shared/files');
    await dismissMobileSidebarIfPresent(page);

    const link = page.locator('[data-test="files-download"]');
    await expect(link).toHaveJSProperty('tagName', 'A');
    await expect(link).toHaveAttribute('href', '/api/files/download/clip.mp4');
    await expect(link).toHaveAttribute('download', 'clip.mp4');
    expect(fetched, 'nothing fetches the file before the link is followed').toEqual([]);
    expect(s.opened).toHaveLength(0);
  });
});
