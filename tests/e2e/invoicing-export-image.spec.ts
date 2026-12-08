import { test, expect, type Page, type Route } from '@playwright/test';
import { seedTrustedSessionAs, dismissMobileSidebarIfPresent } from './helpers/mockBackend';
import { cannotFitLine, captionTail, fileNameFor, wireOf, withTail } from '../../src/components/invoicing/exportFormat.js';

/** A PDF download's format and size (system_3 #13293, child B of #12915;
 *  design ack c83384, recorded under §3.159 Decision 2). Three downloads
 *  offer it: the Book's PDF, the merged PDF of the ticked invoices, and one
 *  invoice's PDF in the editor. PDF downloads as before; a picture format
 *  posts the same PDF to /invoicing/export/image (aspirant-server #13292)
 *  and saves its answer. Every call is answered by an in-memory fake; a
 *  catch-all /api/ → 404 is registered FIRST, so nothing reaches a server.
 *  Invented records. */

type Json = Record<string, any>;

const json = (route: Route, status: number, body: Json) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const invoice = (id: number, status: string, number: string) => ({
  id, status, client_id: 1, client_name: 'Galerie Nord', invoice_number: number, number: id,
  issue_date: '2026-07-02T00:00:00Z', service_date_from: '2026-07-01T00:00:00Z', service_date_to: '2026-07-01T00:00:00Z',
  vat_rate_bp: 0, total_cents: 35000, currency: 'EUR', payment_ids: [],
});

interface Image {
  status: number;
  smallestKb?: number;
}

interface Fake {
  invoices: Json[];
  image: Image;
  // The export/image requests' form fields, in order.
  posts: Array<{ format: string; max_kb: string; file: string }>;
  requests: string[];
}

const newFake = (): Fake => ({
  invoices: [invoice(3, 'issued', '2026-003'), invoice(2, 'cancelled', '2026-002')],
  image: { status: 200 },
  posts: [],
  requests: [],
});

// A multipart field's value, read from the posted body.
const field = (body: string, name: string) => {
  const m = body.match(new RegExp(`name="${name}"(?:; filename="[^"]*")?\\r\\n(?:Content-Type: [^\\r]*\\r\\n)?\\r\\n([\\s\\S]*?)\\r\\n--`));
  return m ? m[1] : '';
};

const PDF = '%PDF-1.4 invented';
const PICTURE: Record<string, { type: string; body: string }> = {
  png: { type: 'image/png', body: '\x89PNG invented' },
  jpeg: { type: 'image/jpeg', body: '\xff\xd8 invented' },
  pdf: { type: 'application/pdf', body: '%PDF-1.4 pictures' },
};

async function mock(page: Page, fake: Fake): Promise<void> {
  await page.route(/\/api\//, (route) => json(route, 404, { error: { code: 'not_found', message: 'not stubbed' } }));
  await page.route(/\/api\/invoicing\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    fake.requests.push(`${method} ${path}${url.search}`);
    if (path === '/invoicing/profile') return json(route, 200, { saved: true, profile: { full_name: 'Flower Example', address: 'Weg 1', steuernummer: '12/345/67890', is_kleinunternehmer: true, invoice_number_prefix: '2026', next_invoice_number: 4 } });
    if (path === '/invoicing/clients') return json(route, 200, { clients: [{ id: 1, name: 'Galerie Nord', address: 'Nordweg 2\n13353 Berlin' }] });
    if (path === '/invoicing/payments' && method === 'GET') {
      return json(route, 200, { payments: url.searchParams.get('removed') ? [] : [{ id: 10, kind: 'incoming', entry: 'manual', source: 'manual', transaction_id: 'M-1', method: 'bank_transfer', reference: '', paid_on: '2026-07-14T00:00:00Z', currency: 'EUR', gross_cents: 35000, sender_name: 'Galerie Nord', sender_email: '', note: 'Wandbild Juli', category: 'paid_work', client_id: 1, on_invoice: false }] });
    }
    if (path === '/invoicing/expenses') return json(route, 200, { expenses: [] });
    if (path === '/invoicing/audit-events') return json(route, 200, { events: [] });
    if (path === '/invoicing/book/selection') return json(route, 200, { selection: { preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [] }, presets: [{ id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] }] });
    if (path === '/invoicing/expense-categories') return json(route, 200, { categories: [] });
    if (path === '/invoicing/invoices' && method === 'GET') {
      const status = url.searchParams.get('status');
      return json(route, 200, { invoices: fake.invoices.filter((i) => !status || i.status === status) });
    }
    if (path === '/invoicing/validation') return json(route, 200, { ok: true, violations: [], warnings: [] });
    if (path === '/invoicing/export/invoices-merged.pdf') return route.fulfill({ status: 200, contentType: 'application/pdf', body: PDF });
    const one = path.match(/^\/invoicing\/invoices\/(\d+)(\/pdf)?$/);
    if (one) {
      const inv = fake.invoices.find((i) => i.id === Number(one[1]));
      if (!inv) return json(route, 404, { error: { code: 'not_found', message: 'no such invoice' } });
      if (one[2]) return route.fulfill({ status: 200, contentType: 'application/pdf', body: PDF });
      return json(route, 200, { invoice: inv, line_items: [{ id: 1, position: 1, description: 'Wandbild Juli', quantity_milli: 1000, unit_price_cents: 35000, line_total_cents: 35000 }], payments: [], warnings: [], client_name: inv.client_name, restorable_payment_ids: [] });
    }
    if (path === '/invoicing/export/image' && method === 'POST') {
      const body = (req.postDataBuffer() || Buffer.from('')).toString('latin1');
      const post = { format: field(body, 'format'), max_kb: field(body, 'max_kb'), file: field(body, 'file') };
      fake.posts.push(post);
      if (fake.image.status === 422) {
        return json(route, 422, { error: { code: 'cannot_fit', field: 'max_kb', limit: Number(post.max_kb), message: 'cannot fit', details: { smallest_kb: fake.image.smallestKb } } });
      }
      if (fake.image.status !== 200) return json(route, fake.image.status, { error: { code: 'busy', message: 'busy' } });
      const pic = PICTURE[post.format];
      return route.fulfill({ status: 200, contentType: pic.type, headers: { 'Content-Disposition': `attachment; filename="Rechnungsbild.${post.format === 'jpeg' ? 'jpg' : post.format}"` }, body: pic.body });
    }
    return json(route, 404, { error: { code: 'not_found', message: `unmocked ${method} ${path}` } });
  });
}

async function openTab(page: Page, fake: Fake, tab: 'Book' | 'Invoices'): Promise<void> {
  await mock(page, fake);
  await seedTrustedSessionAs(page, 'vinoly');
  await page.goto('/member/personal/invoicing');
  await dismissMobileSidebarIfPresent(page);
  await page.getByRole('tab', { name: tab, exact: true }).click();
}

const scopeOf = (page: Page, test: string) => page.locator(`[data-test="${test}"]`);
async function choose(page: Page, scope: string, select: 'Format' | 'Size', option: string) {
  await scopeOf(page, scope).getByRole('combobox', { name: select }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test.describe('#13293 the words', () => {
  test('captions, file names, the cannot_fit line and the wire', () => {
    expect(captionTail({ format: 'pdf', size: '200' })).toBe('');
    expect(captionTail({ format: 'png', size: '200' })).toBe('One image of every page, stacked, at most 200 KB.');
    expect(captionTail({ format: 'image-pdf', size: '1024' })).toBe('The pages as pictures in one PDF, at most 1 MB. Its text cannot be selected or searched.');
    expect(withTail('1 selected invoice in one PDF.', { format: 'jpeg', size: '500' })).toBe('1 selected invoice in one PDF. One image of every page, stacked, at most 500 KB.');
    expect(withTail('3 entries counted with Work only, month by month, with each month\'s totals', { format: 'png', size: '200' })).toBe(
      '3 entries counted with Work only, month by month, with each month\'s totals. One image of every page, stacked, at most 200 KB.',
    );
    expect(fileNameFor('Rechnungen-2026-07-20-1200.pdf', { format: 'png', size: '200' })).toBe('Rechnungen-2026-07-20-1200.png');
    expect(fileNameFor('Rechnungen-2026-07-20-1200.pdf', { format: 'jpeg', size: '200' })).toBe('Rechnungen-2026-07-20-1200.jpg');
    expect(fileNameFor('Rechnungen-2026-07-20-1200.pdf', { format: 'image-pdf', size: '200' })).toBe('Rechnungen-2026-07-20-1200-Bild.pdf');
    expect(fileNameFor('Rechnung-2026-003.pdf', { format: 'pdf', size: '500' })).toBe('Rechnung-2026-003.pdf');
    expect(cannotFitLine(340)).toBe('This cannot be made smaller than 340 KB and stay readable. Choose 500 KB.');
    expect(cannotFitLine(700)).toBe('This cannot be made smaller than 700 KB and stay readable. Choose 1 MB.');
    expect(cannotFitLine(1300)).toBe('This cannot be made smaller than 1300 KB and stay readable. Choose PDF, which keeps its own size.');
    expect(wireOf({ format: 'pdf', size: '500' })).toBeNull();
    expect(wireOf({ format: 'image-pdf', size: '500' })).toEqual({ format: 'pdf', max_kb: '500' });
    expect(wireOf({ format: 'jpeg', size: '1024' })).toEqual({ format: 'jpeg', max_kb: '1024' });
  });
});

test.describe('#13293 the Book\'s PDF', () => {
  const button = (page: Page) => page.locator('[data-test="book-pdf"]');
  const caption = (page: Page) => page.locator('[data-test="book-pdf-caption"]');

  test('PDF is the default: no Size, the label and caption as before, and no picture request', async ({ page }) => {
    const fake = newFake();
    await openTab(page, fake, 'Book');
    const format = scopeOf(page, 'book-pdf-format');
    await expect(format.getByRole('combobox', { name: 'Format' })).toContainText('PDF');
    await expect(format.getByRole('combobox', { name: 'Size' })).toHaveCount(0);
    await expect(button(page)).toHaveText('Book entries (PDF)');
    await expect(caption(page)).not.toContainText('at most');
    const before = fake.requests.length;
    const done = page.waitForEvent('download');
    await button(page).click();
    expect((await done).suggestedFilename()).toMatch(/\.pdf$/);
    // The Book's PDF is made in the browser, as before: no request at all.
    expect(fake.requests.slice(before)).toEqual([]);
    expect(fake.posts).toHaveLength(0);
  });

  test('PNG at 200 KB: named on the button and caption, posted, saved as .png', async ({ page }) => {
    const fake = newFake();
    await openTab(page, fake, 'Book');
    await choose(page, 'book-pdf-format', 'Format', 'PNG');
    await expect(scopeOf(page, 'book-pdf-format').getByRole('combobox', { name: 'Size' })).toContainText('200 KB');
    await expect(button(page)).toHaveText('Book entries (PNG)');
    await expect(caption(page)).toContainText('One image of every page, stacked, at most 200 KB.');
    const done = page.waitForEvent('download');
    await button(page).click();
    const file = await done;
    expect(file.suggestedFilename()).toMatch(/\.png$/);
    expect(fake.posts).toHaveLength(1);
    expect(fake.posts[0]).toMatchObject({ format: 'png', max_kb: '200' });
    // The posted file is the Book's PDF. WebKit's request interception
    // hands a route a Blob part empty (a 19-byte Blob posted from the page
    // arrives as '' on mobile-safari and whole on chromium), so its bytes
    // are read on chromium only.
    if (test.info().project.name === 'chromium') expect(fake.posts[0].file.startsWith('%PDF-')).toBe(true);
  });

  test('Image PDF at 500 KB says what it costs and saves -Bild.pdf', async ({ page }) => {
    const fake = newFake();
    await openTab(page, fake, 'Book');
    await choose(page, 'book-pdf-format', 'Format', 'Image PDF');
    await choose(page, 'book-pdf-format', 'Size', '500 KB');
    await expect(button(page)).toHaveText('Book entries (Image PDF)');
    await expect(caption(page)).toContainText('The pages as pictures in one PDF, at most 500 KB. Its text cannot be selected or searched.');
    const done = page.waitForEvent('download');
    await button(page).click();
    expect((await done).suggestedFilename()).toMatch(/-Bild\.pdf$/);
    expect(fake.posts[0]).toMatchObject({ format: 'pdf', max_kb: '500' });
  });

  test('cannot_fit is said under the button with the next size, focus stays, and a new Size clears it', async ({ page }) => {
    const fake = newFake();
    fake.image = { status: 422, smallestKb: 340 };
    await openTab(page, fake, 'Book');
    await choose(page, 'book-pdf-format', 'Format', 'JPEG');
    await button(page).click();
    const line = page.locator('[data-test="book-pdf-error"]');
    await expect(line).toHaveText('This cannot be made smaller than 340 KB and stay readable. Choose 500 KB.');
    await expect(line).toHaveAttribute('role', 'alert');
    await expect(button(page)).toBeFocused();
    await choose(page, 'book-pdf-format', 'Size', '500 KB');
    await expect(line).toHaveCount(0);
    // A new "Paid in" clears it too (c83384 1).
    await button(page).click();
    await expect(line).toBeVisible();
    await page.getByRole('combobox', { name: 'Paid in' }).click();
    await page.getByRole('option', { name: 'July 2026', exact: true }).click();
    await expect(line).toHaveCount(0);
  });

  test('past the largest preset, the line sends ze to PDF', async ({ page }) => {
    const fake = newFake();
    fake.image = { status: 422, smallestKb: 1300 };
    await openTab(page, fake, 'Book');
    await choose(page, 'book-pdf-format', 'Format', 'PNG');
    await choose(page, 'book-pdf-format', 'Size', '1 MB');
    await button(page).click();
    await expect(page.locator('[data-test="book-pdf-error"]')).toHaveText('This cannot be made smaller than 1300 KB and stay readable. Choose PDF, which keeps its own size.');
  });

  test('the choice is remembered in this browser, per surface', async ({ page }) => {
    const fake = newFake();
    await openTab(page, fake, 'Book');
    await choose(page, 'book-pdf-format', 'Format', 'JPEG');
    await choose(page, 'book-pdf-format', 'Size', '1 MB');
    await page.reload();
    await dismissMobileSidebarIfPresent(page);
    await page.getByRole('tab', { name: 'Book', exact: true }).click();
    const format = scopeOf(page, 'book-pdf-format');
    await expect(format.getByRole('combobox', { name: 'Format' })).toContainText('JPEG');
    await expect(format.getByRole('combobox', { name: 'Size' })).toContainText('1 MB');
    await expect(button(page)).toHaveText('Book entries (JPEG)');
    // The Invoices tab has its own choice, still PDF.
    await page.getByRole('tab', { name: 'Invoices', exact: true }).click();
    await expect(page.locator('[data-test="download-merged"]')).toHaveText('Invoice list (single PDF)');
  });
});

test.describe('#13293 the merged PDF on the Invoices tab', () => {
  const download = (page: Page) => page.locator('[data-test="download-merged"]');

  test('PDF is the default: the label, the caption and the request as before, and no picture request', async ({ page }) => {
    const fake = newFake();
    await openTab(page, fake, 'Invoices');
    await page.getByRole('checkbox', { name: 'Select invoice 2026-003' }).check();
    await expect(scopeOf(page, 'merged-format').getByRole('combobox', { name: 'Format' })).toContainText('PDF');
    await expect(scopeOf(page, 'merged-format').getByRole('combobox', { name: 'Size' })).toHaveCount(0);
    await expect(download(page)).toHaveText('Invoice list (single PDF)');
    await expect(page.locator('[data-test="export-merged-scope"]')).toHaveText('1 selected invoice in one PDF.');
    const done = page.waitForEvent('download');
    await download(page).click();
    expect((await done).suggestedFilename()).toMatch(/^Rechnungen-\d{4}-\d{2}-\d{2}-\d{4}\.pdf$/);
    expect(fake.requests.some((r) => r.startsWith('GET /invoicing/export/invoices-merged.pdf?ids=3'))).toBe(true);
    expect(fake.posts).toHaveLength(0);
  });

  test('PNG: the label, the caption, the check, then the merged PDF posted and saved as .png', async ({ page }) => {
    const fake = newFake();
    await openTab(page, fake, 'Invoices');
    await page.getByRole('checkbox', { name: 'Select invoice 2026-003' }).check();
    await expect(scopeOf(page, 'merged-format').getByRole('combobox', { name: 'Size' })).toHaveCount(0);
    await choose(page, 'merged-format', 'Format', 'PNG');
    await expect(download(page)).toHaveText('Invoice list (single PNG)');
    // The scope names the file the button makes (design ack c86824 1).
    await expect(page.locator('[data-test="export-merged-scope"]')).toHaveText('1 selected invoice in one PNG. One image of every page, stacked, at most 200 KB.');
    const done = page.waitForEvent('download');
    await download(page).click();
    expect((await done).suggestedFilename()).toMatch(/^Rechnungen-\d{4}-\d{2}-\d{2}-\d{4}\.png$/);
    const merged = fake.requests.findIndex((r) => r.startsWith('GET /invoicing/export/invoices-merged.pdf?ids=3'));
    const posted = fake.requests.indexOf('POST /invoicing/export/image');
    expect(merged).toBeGreaterThan(-1);
    expect(posted).toBeGreaterThan(merged);
    expect(fake.posts[0]).toMatchObject({ format: 'png', max_kb: '200' });
  });

  test('cannot_fit is said under the selection row and in the check screen', async ({ page }) => {
    const fake = newFake();
    fake.image = { status: 422, smallestKb: 340 };
    await openTab(page, fake, 'Invoices');
    await page.getByRole('checkbox', { name: 'Select invoice 2026-003' }).check();
    await choose(page, 'merged-format', 'Format', 'JPEG');
    await expect(page.locator('[data-test="export-merged-scope"]')).toContainText('1 selected invoice in one JPEG.');
    // Image PDF is a PDF, so it keeps the word.
    await choose(page, 'merged-format', 'Format', 'Image PDF');
    await expect(page.locator('[data-test="export-merged-scope"]')).toContainText('1 selected invoice in one PDF.');
    await choose(page, 'merged-format', 'Format', 'JPEG');
    await download(page).click();
    const line = 'This cannot be made smaller than 340 KB and stay readable. Choose 500 KB.';
    await expect(page.locator('[data-test="download-error"]')).toHaveText(line);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('[data-test="merge-error"]')).toHaveText(line);
    await choose(page, 'merged-format', 'Size', '500 KB');
    await expect(page.locator('[data-test="merge-error"]')).toHaveCount(0);
  });
});

test.describe('#13293 one invoice\'s PDF in the editor', () => {
  async function openInvoice(page: Page, fake: Fake, number: string) {
    await openTab(page, fake, 'Invoices');
    await page.locator('[data-test="invoice-row"]', { hasText: number }).getByText('Galerie Nord').click();
    await expect(page.getByRole('dialog')).toBeVisible();
  }

  test('PDF keeps the link as it was; JPEG is a button that posts the same PDF', async ({ page }) => {
    const fake = newFake();
    await openInvoice(page, fake, '2026-003');
    const dialog = page.getByRole('dialog');
    const pdf = dialog.locator('[data-test="invoice-pdf"]');
    await expect(pdf).toHaveText('Download PDF');
    await expect(pdf).toHaveAttribute('href', /\/invoicing\/invoices\/3\/pdf$/);
    await expect(dialog.locator('[data-test="invoice-pdf-caption"]')).toHaveCount(0);
    expect(fake.posts).toHaveLength(0);
    await choose(page, 'invoice-pdf-format', 'Format', 'JPEG');
    await expect(pdf).toHaveText('Download JPEG');
    expect(await pdf.evaluate((el) => el.tagName)).toBe('BUTTON');
    await expect(dialog.locator('[data-test="invoice-pdf-caption"]')).toHaveText('One image of every page, stacked, at most 200 KB.');
    const done = page.waitForEvent('download');
    await pdf.click();
    expect((await done).suggestedFilename()).toBe('Rechnung-2026-003.jpg');
    expect(fake.posts[0]).toMatchObject({ format: 'jpeg', max_kb: '200' });
  });

  test('a cancelled invoice\'s picture is made from the marked copy and says so', async ({ page }) => {
    const fake = newFake();
    await openInvoice(page, fake, '2026-002');
    await choose(page, 'invoice-pdf-format', 'Format', 'PNG');
    const pdf = page.getByRole('dialog').locator('[data-test="invoice-pdf"]');
    await expect(pdf).toHaveText('Download PNG (marked cancelled)');
    const done = page.waitForEvent('download');
    await pdf.click();
    expect((await done).suggestedFilename()).toBe('Rechnung-2026-002-storniert.png');
  });

  test('cannot_fit is said under the download, and a new Format clears it', async ({ page }) => {
    const fake = newFake();
    fake.image = { status: 422, smallestKb: 340 };
    await openInvoice(page, fake, '2026-003');
    await choose(page, 'invoice-pdf-format', 'Format', 'PNG');
    await page.getByRole('dialog').locator('[data-test="invoice-pdf"]').click();
    const line = page.getByRole('dialog').locator('[data-test="invoice-pdf-error"]');
    await expect(line).toHaveText('This cannot be made smaller than 340 KB and stay readable. Choose 500 KB.');
    await choose(page, 'invoice-pdf-format', 'Format', 'PDF');
    await expect(line).toHaveCount(0);
  });
});
