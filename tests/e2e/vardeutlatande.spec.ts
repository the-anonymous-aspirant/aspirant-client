import { test, expect, type Page } from '@playwright/test';
import {
  installCommanderMocks,
  dismissMobileSidebarIfPresent,
  PDF_UPLOAD_PAYLOAD,
  OPERATOR_DEFAULTS,
  GOLDEN_DOCX,
  seedTrustedSessionAs,
} from './helpers/mockBackend';

const REVIEW_LEGEND = 'Granska och justera';

/** Drive the upload step and wait for the review step to render. */
async function walkToReview(page: Page): Promise<void> {
  await page.goto('/member/personal/valuation-statement');
  await dismissMobileSidebarIfPresent(page);
  await expect(page.locator('h1', { hasText: 'Värdeutlåtande' })).toBeVisible();
  // The file input is `display: none`; setInputFiles bypasses that.
  await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
  await page.getByRole('button', { name: /Extrahera värden/ }).click();
  await expect(page.getByRole('heading', { name: new RegExp(REVIEW_LEGEND) })).toBeVisible({
    timeout: 15_000,
  });
}

test.describe('Värdeutlåtande BR-flow regression', () => {
  test.beforeEach(async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page);
  });

  test('#884 dropzone signals multi-file upload', async ({ page }) => {
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await expect(page.locator('.dropzone-headline')).toContainText(/flera/i);
    const fileInput = page.locator('input[type="file"]');
    await expect(fileInput).toHaveAttribute('multiple', '');
    await expect(fileInput).toHaveAttribute('accept', /pdf/);
  });

  test('#879 operator defaults pre-fill the review form', async ({ page }) => {
    await walkToReview(page);
    // Each field's <input v-model> mirrors reviewedFields.{key}; the
    // hydrateReview pass copies operator_defaults into the matching slots.
    const ortInput = page.locator('.field-row', { hasText: /^Ort/ }).locator('input');
    await expect(ortInput).toHaveValue(OPERATOR_DEFAULTS.ort);

    const namnInput = page.locator('.field-row', { hasText: 'Mäklarens namn' }).locator('input');
    await expect(namnInput).toHaveValue(OPERATOR_DEFAULTS.maklare_namn);

    const titelInput = page.locator('.field-row', { hasText: 'Titel/funktion' }).locator('input');
    await expect(titelInput).toHaveValue(OPERATOR_DEFAULTS.maklare_titel);

    const foretagInput = page.locator('.field-row', { hasText: 'Företagets namn' }).locator('input');
    await expect(foretagInput).toHaveValue(OPERATOR_DEFAULTS.foretag);
  });

  test('#877 confidence buckets paint each row, legibly', async ({ page }) => {
    await walkToReview(page);

    // The extract fixture seeds at least one row per bucket. Two things are
    // asserted per bucket, and the second one is why this test was rewritten:
    //
    //   1. the control's fill is that bucket's colour mixed into the field
    //      surface, and its left edge is the bucket's solid colour;
    //   2. the value inside it is READABLE against that fill.
    //
    // (2) exists because the original form of this test — an exact
    // `backgroundColor === 'rgba(72, 187, 120, 0.12)'` on the row's <input> —
    // passed while the fields were unreadable at 1.18:1. A translucent tint
    // REPLACES a fill rather than layering over it, so the 12% colour was
    // compositing straight onto the dark card and the ink sat on top of the
    // result. Every assertion in the suite read a colour; none read a ratio.
    //
    // The fill is now `color-mix(... 12%, var(--surface-elevated))`, whose
    // computed value serializes as `color(srgb …)` in some engines and
    // `rgb(…)` in others — so both this test and its expectation are computed
    // through a canvas, which normalizes either form to real channel bytes and
    // keeps the assertion engine-independent rather than pinned to one
    // browser's serialization.
    //
    // The control selector is `.field__control, .select__trigger,
    // .field__textarea, input` because the tinted SURFACE moved, not the
    // assertion: rows whose value control is now an AspInput carry the fill on
    // the component's `.field__control`, an AspSelect carries it on its
    // `.select__trigger` (a <button>, which no `select` selector reaches), an
    // AspTextarea on its `.field__textarea`, and rows still holding a native
    // date picker match `input` unchanged. `querySelector` takes document
    // order, which puts a component's own surface node ahead of anything
    // inside it.
    const BUCKETS: Array<[string, string]> = [
      ['confident', '#38a169'],
      ['uncertain', '#dd6b20'],
      ['manual', '#3182ce'],
      ['not-found', '#e53e3e'],
    ];

    for (const [bucket, solid] of BUCKETS) {
      const row = page.locator(`.field-row.${bucket}`).first();
      await expect(row, `${bucket} bucket should be present in the fixture`).toBeVisible();

      const measured = await row.evaluate((el, hex) => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        const rgb = (css: string): [number, number, number] => {
          ctx.fillStyle = '#000';
          ctx.fillStyle = css;
          ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        const relLum = ([r, g, b]: [number, number, number]) => {
          const f = (v: number) => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };

        const control = el.querySelector(
          '.field__control, .select__trigger, .field__textarea, input',
        ) as HTMLElement;
        // On a migrated row the ink lives on the component's inner <input>;
        // on a native row the control IS the inked element.
        const inked = (el.querySelector('.field__input') as HTMLElement) || control;
        const cs = getComputedStyle(control);

        const fill = rgb(cs.backgroundColor);
        const ink = rgb(getComputedStyle(inked).color);
        const edge = rgb(cs.borderLeftColor);

        // What the fill SHOULD be: the bucket colour at 12% over whatever
        // --surface-elevated resolves to in the active theme. Derived at run
        // time from the token, so the expectation follows a theme change
        // instead of pinning one palette.
        const surface = rgb(
          getComputedStyle(document.documentElement).getPropertyValue('--surface-elevated').trim(),
        );
        const want = rgb(hex).map((c, i) => c * 0.12 + surface[i] * 0.88) as [
          number,
          number,
          number,
        ];

        const l1 = relLum(ink) + 0.05;
        const l2 = relLum(fill) + 0.05;

        return {
          kind: control.classList.contains('field__control') ? 'AspInput' : control.tagName,
          fill,
          want,
          edge,
          edgeWidth: cs.borderLeftWidth,
          contrast: Math.max(l1, l2) / Math.min(l1, l2),
        };
      }, solid);

      // 1a — the fill is this bucket's colour mixed into the field surface.
      for (let i = 0; i < 3; i++) {
        expect(
          Math.abs(measured.fill[i] - measured.want[i]),
          `${bucket}: fill channel ${i} was ${measured.fill[i]}, expected ~${Math.round(measured.want[i])} (control: ${measured.kind})`,
        ).toBeLessThanOrEqual(2);
      }

      // 1b — and the 4px left edge carries the bucket's solid colour.
      expect(measured.edgeWidth, `${bucket}: left edge width`).toBe('4px');

      // 2 — the value in it is readable. AA body text is 4.5:1; the measured
      // value at the time of writing is ~8.4:1, so this has real headroom and
      // is not a rubber stamp.
      expect(
        measured.contrast,
        `${bucket}: value ink measured ${measured.contrast.toFixed(2)}:1 against its own field fill (control: ${measured.kind})`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('#1828 comparables block is not rendered', async ({ page }) => {
    // The "Jämförbara försäljningar (från Datavärdering)" block used to
    // sit in the review step. It was removed 2026-07-08 because it
    // overflowed horizontally and broke navigation on the whole page.
    // The commander /extract endpoint still returns comparable_sales in
    // its payload; the view now ignores them. Any future re-add ships
    // as a separate PR with proper width containment.
    await walkToReview(page);
    await expect(page.locator('.comparables-block')).toHaveCount(0);
    await expect(page.locator('.comparable-card')).toHaveCount(0);
    await expect(page.locator('.range-chart')).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: /Jämförbara försäljningar/ }),
    ).toHaveCount(0);
  });

  test('#880 source-date inputs use the native date picker', async ({ page }) => {
    await walkToReview(page);
    const dateInputs = [
      'Datavärdering',
      'Fastighetsutdrag',
      'Lägenhetsförteckning',
      'Datum',
    ];
    for (const label of dateInputs) {
      const input = page.locator('.field-row', { hasText: new RegExp(`^${label}`) }).locator('input');
      await expect(input).toHaveAttribute('type', 'date');
    }
  });

  test('#881 PDF export ships the download with application/pdf', async ({ page }) => {
    await walkToReview(page);

    const generateRequest = page.waitForRequest(
      req => req.url().includes('/valuation-statement/generate') && req.url().includes('format=pdf'),
    );
    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();
    const req = await generateRequest;
    const response = await req.response();
    expect(response?.status()).toBe(200);
    expect(response?.headers()['content-type']).toBe('application/pdf');

    // The "Klart!" step ships both formats side-by-side; the .pdf link
    // proves the LibreOffice path was taken (the 503-fallback drops it
    // and leaves the .docx-only flow).
    const pdfLink = page.getByRole('link', { name: 'Ladda ner .pdf' });
    await expect(pdfLink).toBeVisible();
    await expect(pdfLink).toHaveAttribute('download', /\.pdf$/);
  });

  test('#881 fallback path: 503 on PDF still ships the docx download', async ({ page }) => {
    await installCommanderMocks(page, { pdfReturns503: true });
    await walkToReview(page);
    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();
    const docxLink = page.getByRole('link', { name: 'Ladda ner .docx' });
    await expect(docxLink).toBeVisible({ timeout: 10_000 });
    // The PDF button hides when LibreOffice isn't available so the
    // operator isn't offered a broken link.
    await expect(page.getByRole('link', { name: 'Ladda ner .pdf' })).toHaveCount(0);
  });

  test('#1026 done step offers both .pdf and .docx downloads side-by-side', async ({ page }) => {
    // Operator follow-up: docx + pdf must both be reachable from the same
    // UI. Pre-fix the Done step exposed a single download whose extension
    // followed whichever format the doGenerate flow had cached.
    await walkToReview(page);
    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();

    const pdfLink = page.getByRole('link', { name: 'Ladda ner .pdf' });
    const docxLink = page.getByRole('link', { name: 'Ladda ner .docx' });
    await expect(pdfLink).toBeVisible({ timeout: 10_000 });
    await expect(docxLink).toBeVisible();

    // Both links carry the right MIME extension on their `download`
    // attribute so the browser saves under the .pdf / .docx name.
    await expect(pdfLink).toHaveAttribute('download', /\.pdf$/);
    await expect(docxLink).toHaveAttribute('download', /\.docx$/);

    // The .docx blob is reachable as a non-empty body.
    const docxHref = await docxLink.getAttribute('href');
    expect(docxHref).toMatch(/^blob:/);
    const docxBytes = await page.evaluate(async (url) => {
      const blob = await (await fetch(url)).blob();
      return blob.size;
    }, docxHref);
    expect(docxBytes).toBeGreaterThan(0);
  });

  test('#992 every bordered review-step box keeps its content within bounds at desktop and mobile', async ({ page }) => {
    // Operator (2026-06-22) reported that the "small boxes with
    // värderingsinformation" still escape their bounding boxes on
    // desktop. The root-cause ask (per the task body) is to govern
    // overflow at the box level rather than chasing per-instance
    // regressions: every bordered or bounded box in the review step
    // must keep every descendant text node inside its visible
    // rectangle, at BOTH desktop and mobile widths. Boxes covered:
    //   - .field-block (Värderingsobjekt / Källdokument / Värdebedömning
    //                    / Utfärdare — the property-metadata fieldsets)
    // The .range-chart / .comparable-card / .comparables-block boxes
    // covered here pre-#1828 were removed together with the
    // comparables-block whose horizontal overflow broke navigation on
    // the whole page (2026-07-08 removal).
    const viewports = [
      { label: 'desktop', width: 1280, height: 900 },
      { label: 'mobile', width: 375, height: 800 },
    ];
    const boxSelectors = [
      '.field-block',
    ];
    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await walkToReview(page);
      for (const selector of boxSelectors) {
        const boxes = page.locator(selector);
        const count = await boxes.count();
        expect(count, `${viewport.label}: expected ${selector} to render`).toBeGreaterThan(0);
        for (let i = 0; i < count; i++) {
          const overflow = await boxes.nth(i).evaluate(el => {
            const boxRect = (el as HTMLElement).getBoundingClientRect();
            // Cover every text-bearing leaf inside the box. Inputs and
            // textareas overflow horizontally via their own scroll, so we
            // also assert that their bounding boxes sit inside the parent
            // — the rendered scrollbar gutter still counts as "escaped".
            const nodes = (el as HTMLElement).querySelectorAll(
              'span, dt, dd, p, legend, label, input, select, textarea, h4, h5, .select__trigger',
            );
            return Array.from(nodes).flatMap(n => {
              // A node that is not rendered (display: none) has no box to
              // escape with: its rect is all zeros, which reads as "left of
              // the box". The date field's empty line is one while the field
              // holds a date (system_3 #12811).
              if (!(n as HTMLElement).getClientRects().length) return [];
              const nr = (n as HTMLElement).getBoundingClientRect();
              // 1px tolerance for subpixel rounding.
              const right = nr.right - boxRect.right;
              const left = boxRect.left - nr.left;
              if (right > 1 || left > 1) {
                return [{ tag: (n as HTMLElement).tagName, text: (n.textContent || '').trim().slice(0, 40), right, left }];
              }
              return [];
            });
          });
          expect(
            overflow,
            `${viewport.label} ${selector}#${i} has descendants overflowing the box: ${JSON.stringify(overflow)}`,
          ).toEqual([]);
        }
      }
      // Reset to a fresh navigation between viewports so the next pass
      // starts from a clean Vue tree rather than re-using the same DOM.
      await page.goto('about:blank');
    }
  });

  test('#959 every wizard step renders through the canonical ValuationStep wrapper, centered', async ({ page }) => {
    // Slow both transient endpoints so the extracting + generating steps
    // stay on screen long enough to inspect their layout.
    await installCommanderMocks(page, { extractDelayMs: 1500, generateDelayMs: 1500 });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);

    // Step 1: Upload — wrapper rendered.
    await assertSingleCanonicalStep(page);

    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    // Step 2: Extracting.
    await expect(page.locator('.progress-bar').first()).toBeVisible();
    await assertSingleCanonicalStep(page);

    // Step 3: Review.
    await expect(page.getByRole('heading', { name: /Granska och justera/ })).toBeVisible({
      timeout: 5_000,
    });
    await assertSingleCanonicalStep(page);

    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();

    // Step 4: Generating.
    await expect(page.locator('.progress-bar--lg')).toBeVisible();
    await assertSingleCanonicalStep(page);

    // Step 5: Done — and the action row sits on the card's center axis,
    // the regression guard for #959 / #936. Pre-refactor, .done-actions
    // was a full-width block-flex row whose buttons fell to the left;
    // post-refactor it's a flex-item inside the narrow wrapper and
    // centers naturally.
    await expect(page.getByRole('heading', { name: /Klart/ })).toBeVisible({ timeout: 5_000 });
    await assertSingleCanonicalStep(page);

    const card = await page.locator('.valuation-step').boundingBox();
    const actions = await page.locator('.done-actions').boundingBox();
    expect(card).toBeTruthy();
    expect(actions).toBeTruthy();
    const cardCenter = card!.x + card!.width / 2;
    const actionsCenter = actions!.x + actions!.width / 2;
    expect(Math.abs(cardCenter - actionsCenter)).toBeLessThan(4);
  });

  test('#991 extracting-step progress bar renders with size and animates', async ({ page }) => {
    // Reinstall mocks with the extract held open, so the extracting step
    // stays on screen until the fill band's `left` has been sampled across
    // frames. A fixed 2.5 s hold closed first on a loaded run (system_3 #13719).
    let release!: () => void;
    const extractGate = new Promise<void>((r) => (release = r));
    await installCommanderMocks(page, { extractGate });

    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    const bar = page.locator('.progress-bar').first();
    await expect(bar).toBeVisible();

    // Track-level regression: bar must occupy a real width and a non-zero
    // height. The previous spinner (#937) collapsed to ~0×0 from an inline
    // span; the bar variant must not regress to a zero-area element.
    const box = await bar.boundingBox();
    expect(box?.width).toBeGreaterThan(100);
    expect(box?.height).toBeGreaterThan(2);

    // Status text is visible and reads as one of the cycling extracting
    // phases — paired with the bar, this is what gives the operator
    // timing intuition rather than just "something is happening".
    await expect(page.locator('.progress-status').first()).toBeVisible();
    await expect(page.locator('.progress-status').first()).toHaveText(
      /(Läser PDF-filer|Klassificerar dokument|Extraherar värden|Bearbetar fält)…/
    );

    // Motion regression: the fill band's computed `left` MUST change
    // between frames. Two samples spaced ~400ms apart cover one full
    // 1.4s slide cycle either at the slow start/end or the fast middle.
    const fill = page.locator('.progress-bar__fill').first();
    const l1 = await fill.evaluate(el => getComputedStyle(el).left);
    await page.waitForTimeout(400);
    const l2 = await fill.evaluate(el => getComputedStyle(el).left);
    expect(l1).not.toBe(l2);

    // Sampled: let the extract answer, and the step moves on to the review.
    release();
    await expect(page.getByRole('heading', { name: new RegExp(REVIEW_LEGEND) })).toBeVisible({ timeout: 15_000 });
  });

  test('#936 done-step action buttons sit in a flex row with a visible gap', async ({ page }) => {
    await walkToReview(page);
    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();
    // After #1026 the Done step ships both formats side-by-side; the .pdf
    // link is the leftmost primary button when LibreOffice is available
    // (which the default mock provides). The spacing guard measures the
    // gap between the FIRST primary action and the secondary 'Skapa ett
    // nytt' button — same pre-#936 contract.
    const downloadLink = page.locator('a.btn-primary', { hasText: /Ladda ner/ }).first();
    await expect(downloadLink).toBeVisible({ timeout: 10_000 });

    const actions = page.locator('.done-actions');
    await expect(actions).toBeVisible();
    const display = await actions.evaluate(el => getComputedStyle(el).display);
    expect(display).toBe('flex');

    // Find the secondary 'Skapa ett nytt' button and assert at least
    // var(--space-lg) (24px) of separation from the LAST primary action.
    // Pre-fix the buttons sat directly adjacent with only inline whitespace
    // between them.
    const primaryLinks = page.locator('a.btn-primary', { hasText: /Ladda ner/ });
    const lastPrimary = await primaryLinks.nth((await primaryLinks.count()) - 1).boundingBox();
    // Located by role+name, not by class: 'Skapa ett nytt' is an AspButton now
    // (#4337), so its class is the DS .btn--secondary, and pinning either app
    // class here would just re-break on the next primitive swap. The contract
    // this test owns is the GAP, not the styling hook.
    const secondary = await page
      .locator('.done-actions')
      .getByRole('button', { name: 'Skapa ett nytt' })
      .boundingBox();
    expect(lastPrimary).toBeTruthy();
    expect(secondary).toBeTruthy();
    const horizontalGap = secondary!.x - (lastPrimary!.x + lastPrimary!.width);
    const verticalGap = secondary!.y - (lastPrimary!.y + lastPrimary!.height);
    expect(Math.max(horizontalGap, verticalGap)).toBeGreaterThanOrEqual(16);
  });

  test('#991 generating-step progress bar animates and shows cycling status', async ({ page }) => {
    await installCommanderMocks(page, { generateDelayMs: 2500 });
    await walkToReview(page);
    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();

    const bar = page.locator('.progress-bar--lg');
    await expect(bar).toBeVisible();

    // Status text is visible and reads as one of the cycling generating
    // phases. Bar + label together replace the single 48px circle the
    // operator could not see animate on desktop (#937).
    await expect(page.locator('.progress-status')).toBeVisible();
    await expect(page.locator('.progress-status')).toHaveText(
      /(Förbereder mall|Bygger underlag|Genererar diagram|Skapar PDF)…/
    );

    const fill = bar.locator('.progress-bar__fill');
    const l1 = await fill.evaluate(el => getComputedStyle(el).left);
    await page.waitForTimeout(400);
    const l2 = await fill.evaluate(el => getComputedStyle(el).left);
    expect(l1).not.toBe(l2);
  });

  test('#1026 marknadsvärde input renders thousands-spaced as the operator types', async ({ page }) => {
    // Operator complaint: '500000' and '5000000' look near-identical at a
    // glance during fast entry. The fix wires the marknadsvärde + intervall
    // inputs to a live thousands-grouping handler so the format updates on
    // every keystroke and the two amounts stay visually distinct mid-entry.
    await walkToReview(page);

    const marknadsvarde = page
      .locator('.field-row', { hasText: /^Marknadsvärde/ })
      .locator('input');
    await marknadsvarde.click();
    // Clear whatever the extract fixture seeded before exercising the
    // live-formatting path — sequenceKeyPresses below mimics fast typing.
    await marknadsvarde.fill('');
    await marknadsvarde.pressSequentially('5000000');
    await expect(marknadsvarde).toHaveValue('5 000 000');

    // Swap to the smaller amount and confirm grouping rebuilds (idempotent
    // on already-spaced input — the regression we'd catch is the formatter
    // double-spacing existing spaces into '50  000').
    await marknadsvarde.fill('');
    await marknadsvarde.pressSequentially('500000');
    await expect(marknadsvarde).toHaveValue('500 000');

    // Intervall behaves the same.
    const intervall = page
      .locator('.field-row', { hasText: /^Intervall/ })
      .locator('input');
    await intervall.click();
    await intervall.fill('');
    await intervall.pressSequentially('50000');
    await expect(intervall).toHaveValue('50 000');
  });

  test('#886 generated docx contract: golden fixture has no run-level yellow highlight', async ({ page }) => {
    // The mocked /generate?format=pdf 503-falls-back to /generate (docx);
    // the docx body is the bundled golden fixture. The test downloads it,
    // unzips word/document.xml and asserts the post-#886 OOXML rule:
    //   ZERO  <w:r><w:rPr><w:highlight w:val="yellow"/>...</w:r>
    //   ANY   <w:pPr><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:pPr>
    //         (operator-invisible after LibreOffice PDF render, per #886)
    await installCommanderMocks(page, { pdfReturns503: true });
    await walkToReview(page);

    const downloadRequest = page.waitForRequest(
      req =>
        req.url().includes('/valuation-statement/generate') &&
        !req.url().includes('format=pdf'),
    );
    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();
    const req = await downloadRequest;
    const response = await req.response();
    const served = await response!.body();

    expect(served.equals(GOLDEN_DOCX)).toBe(true);
    const { documentXml } = await unzipDocx(served);
    const runYellow = (documentXml.match(/<w:r\b[^>]*>\s*<w:rPr>(?:(?!<\/w:r>).)*?<w:highlight\s+w:val="yellow"/gs) || []).length;
    expect(runYellow).toBe(0);
  });

  test('#1172 Om verktyget tab renders the field-first registry from the build-time snapshot', async ({ page }) => {
    // #1106 invariant carried forward: registry ships with the build (no
    // runtime fetch). Count any leak to /about so a regression that re-adds
    // the call red-lines the test rather than silently working off mocked
    // content.
    const aboutCalls: string[] = [];
    await page.route(/\/api\/commander\/valuation-statement\/about/, (route) => {
      aboutCalls.push(route.request().url());
      void route.fulfill({ status: 599, body: 'unexpected /about call' });
    });

    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);

    // 'Om verktyget' is a top-level tab alongside 'Skapa' and 'Tidigare
    // värderingar' (#1172). Not visible until clicked; clicking switches
    // away from the wizard.
    const omVerktygetTab = page.getByRole('tab', { name: 'Om verktyget' });
    await expect(omVerktygetTab).toBeVisible();

    const aboutTab = page.locator('.about-tab');
    await expect(aboutTab).toBeHidden();

    await omVerktygetTab.click();
    await expect(aboutTab).toBeVisible();
    await expect(omVerktygetTab).toHaveAttribute('aria-selected', 'true');

    // 'Senast uppdaterad' metadata renders an ISO date; schema version
    // present as a secondary token.
    await expect(aboutTab.locator('.about-meta')).toContainText('Senast uppdaterad:');
    await expect(aboutTab.locator('.about-meta')).toContainText(/\d{4}-\d{2}-\d{2}/);

    // One row per docx-template slot, each row labelled with the human
    // field name (not the snake_case key) and the priority-ordered
    // strategy chain in compact Swedish prose. Locate the Adress row by
    // the field-key element specifically — substring matches against the
    // chain text would pick up sibling rows (objekt's chain mentions
    // 'Adress' as a source cell).
    const adressField = aboutTab.locator('.about-field', {
      has: page.locator('.about-field-key', { hasText: /^Adress$/ }),
    });
    await expect(adressField).toBeVisible();
    const adressChain = adressField.locator('.about-chain-step');
    await expect(adressChain.nth(0)).toContainText("Fastighetsbyrån prosa: 'Adress:'-raden");
    await expect(adressChain.nth(1)).toContainText("UC-tabell: cellen under rubriken 'Adress'");

    // Engineering identifiers (snake_case strategy names, regex strings)
    // do not bleed into the rendered prose — the audience is a human
    // appraiser, not an engineer.
    await expect(aboutTab).not.toContainText('prose_adress_bullet');
    await expect(aboutTab).not.toContainText('uc_label_adress_below');

    // The whole point of #1106 / #1172: no network call for /about.
    expect(aboutCalls).toEqual([]);
  });

  test('#3014 card text keeps WCAG AA contrast against the card surface', async ({ page }) => {
    // Regression lock for the invisible-text collision: the step card
    // paints --surface-card inside a view whose inherited ink is
    // --text-on-light (the same value), so card text that inherits — or
    // derives from currentColor, as --text-muted does since
    // design-system #27 — rendered at 1.00:1. The card must pair its
    // surface with its own ink; this asserts the outcome, not the token.
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await expect(page.locator('.dropzone-headline')).toBeVisible();

    for (const selector of ['.dropzone-headline', '.valuation-step p.muted', '.dropzone .muted.small']) {
      const ratio = await page.locator(selector).first().evaluate((el) => {
        const parse = (s: string) => {
          let m = s.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
          if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
          m = s.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
          if (m) return { r: 255 * +m[1], g: 255 * +m[2], b: 255 * +m[3], a: m[4] === undefined ? 1 : +m[4] };
          return null;
        };
        const lum = (c: { r: number; g: number; b: number }) => {
          const f = (v: number) => {
            v /= 255;
            return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
        };
        // Effective background: nearest ancestor with an opaque background.
        let bg = null;
        for (let n: Element | null = el; n && !bg; n = n.parentElement) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (c && c.a === 1) bg = c;
        }
        const fg = parse(getComputedStyle(el).color);
        if (!fg || !bg) return 0;
        const eff = fg.a < 1
          ? { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) }
          : fg;
        const l1 = lum(eff);
        const l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      });
      expect(ratio, `${selector} contrast`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

/** Assert exactly one <section.valuation-step> is on screen — the
 *  invariant that the canonical wrapper component owns every step. If
 *  a future step bypasses <ValuationStep> for its own <div class="card">,
 *  this either matches zero (no .valuation-step at all) or matches the
 *  wrong count (wrapper + raw card). Either way it red-lines the test. */
async function assertSingleCanonicalStep(page: Page): Promise<void> {
  const step = page.locator('.valuation-step');
  await expect(step).toHaveCount(1);
  await expect(step).toBeVisible();
}

/** Tiny ZIP central-directory parser. Avoids pulling in a JS zip dep just
 *  for one XML extraction; a docx is a single-shot read of one entry. */
async function unzipDocx(buf: Buffer): Promise<{ documentXml: string }> {
  // End-of-central-directory record begins with PK\x05\x06.
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocdOffset = buf.lastIndexOf(eocdSig);
  if (eocdOffset < 0) throw new Error('not a zip');
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdEntries = buf.readUInt16LE(eocdOffset + 10);

  let p = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central dir');
    const compressionMethod = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const fileNameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localHeaderOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + fileNameLen).toString('utf8');
    if (name === 'word/document.xml') {
      const lhFileNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lhFileNameLen + lhExtraLen;
      const compressed = buf.subarray(dataStart, dataStart + compressedSize);
      const zlib = await import('node:zlib');
      const inflated =
        compressionMethod === 0
          ? compressed
          : zlib.inflateRawSync(compressed);
      return { documentXml: inflated.toString('utf8') };
    }
    p += 46 + fileNameLen + extraLen + commentLen;
  }
  throw new Error('word/document.xml not found in docx');
}

/**
 * system_3 #5362 — a run that recognised nothing must say so.
 *
 * Twice in September the extractor returned HTTP 200 with an empty field set,
 * and the review step rendered its 18 blank inputs exactly as it does for a
 * document it read perfectly. The operator typed everything by hand without
 * knowing anything had failed, and it took a database read two days later to
 * find out. What is asserted here is the difference: with nothing extracted
 * the step says so and names the file, and with a normal response nothing
 * changes.
 */
test.describe('#5362 an extraction that recognised nothing', () => {
  const NOTHING_EXTRACTED = {
    documents: [
      {
        filename: 'FastighetPlus_Exempelstad_ANGATORP_5-46.pdf',
        outcome: 'unrecognised',
        fields: [
          { key: 'objekt', value: null, confidence: 'not_found', source_page: null },
          { key: 'adress', value: null, confidence: 'not_found', source_page: null },
          { key: 'kommun', value: null, confidence: 'not_found', source_page: null },
        ],
      },
    ],
    operator_defaults: {},
  };

  test('says so, names the file, and does not call it an error', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: NOTHING_EXTRACTED });
    await walkToReview(page);

    const warning = page.getByTestId('extract-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('FastighetPlus_Exempelstad_ANGATORP_5-46.pdf');
    // It explains why the form below is blank — that was the missing half.
    await expect(warning).toContainText(/tomma därför/i);
    // An `unrecognised` layout is a report-type / coverage question — telling
    // the user to check the report type is the right advice here.
    await expect(page.getByTestId('extract-warning-hint')).toContainText(/rätt rapporttyp/i);
    // The request succeeded; presenting this as a failed request would send
    // the operator to retry an upload that worked.
    await expect(page.locator('.error-text')).toHaveCount(0);
  });

  test('#5359-F2 a scanned PDF gets the scan caution, not the report-type one', async ({ page }) => {
    // F1's `no_text` outcome means no fingerprint could ever have matched —
    // "check the report type" is wrong advice, and "send the file on" cannot
    // work because there is no layout to add.
    const NO_TEXT = {
      documents: [
        {
          filename: 'skannat_dokument.pdf',
          outcome: 'no_text',
          fields: [
            { key: 'objekt', value: null, confidence: 'not_found', source_page: null },
            { key: 'adress', value: null, confidence: 'not_found', source_page: null },
            { key: 'kommun', value: null, confidence: 'not_found', source_page: null },
          ],
        },
      ],
      operator_defaults: {},
    };

    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: NO_TEXT });
    await walkToReview(page);

    const warning = page.getByTestId('extract-warning');
    await expect(warning).toBeVisible();
    const hint = page.getByTestId('extract-warning-hint');
    await expect(hint).toContainText(/skanning|foto/i);
    await expect(hint).not.toContainText(/rätt rapporttyp/i);
    await expect(page.locator('.error-text')).toHaveCount(0);
  });

  // #5910: `no_text` splits into two sub-kinds that want opposite advice.
  const noTextDoc = (subkind, filename) => ({
    documents: [
      {
        filename,
        outcome: 'no_text',
        diagnostics: { no_text_subkind: subkind, ocr_used: true },
        fields: [
          { key: 'objekt', value: null, confidence: 'not_found', source_page: null },
          { key: 'adress', value: null, confidence: 'not_found', source_page: null },
        ],
      },
    ],
    operator_defaults: {},
  });

  test('#5910 a re-printed vector PDF is told to upload the original, not called a scan', async ({ page }) => {
    // A digital PDF re-printed to outlined glyphs: the text layer is gone but
    // the original extracts cleanly. "It's a scan" is wrong advice.
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: noTextDoc('reprinted_vector', 'omtryckt.pdf') });
    await walkToReview(page);

    const hint = page.getByTestId('extract-warning-hint');
    await expect(hint).toContainText(/originalfilen/i);
    await expect(hint).not.toContainText(/skanning|foto/i);
    await expect(hint).not.toContainText(/rätt rapporttyp/i);
    // OCR was attempted (ocr_used) but recovered nothing (0 filled) — the OCR
    // "verify these values" banner must NOT appear alongside "no values read".
    await expect(page.getByTestId('extract-ocr-hint')).toHaveCount(0);
  });

  test('#5910 a true raster scan still gets the scan caution', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: noTextDoc('raster_scan', 'foto.pdf') });
    await walkToReview(page);

    const hint = page.getByTestId('extract-warning-hint');
    await expect(hint).toContainText(/skanning|foto/i);
    await expect(hint).not.toContainText(/originalfilen/i);
    // The Aspstigen case: a true scan OCR could not read (0 filled). Only the
    // scan caution — never the contradictory OCR verify banner (#5910).
    await expect(page.getByTestId('extract-ocr-hint')).toHaveCount(0);
  });

  test('#5910 an unknown sub-kind falls back to the scan caution, never the new copy', async ({ page }) => {
    // The absent-value discipline: only assert the re-printed advice when the
    // field is present and matches. `unknown` (and absent) must fall through.
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: noTextDoc('unknown', 'okänt.pdf') });
    await walkToReview(page);

    const hint = page.getByTestId('extract-warning-hint');
    await expect(hint).toContainText(/skanning|foto/i);
    await expect(hint).not.toContainText(/originalfilen/i);
    await expect(page.getByTestId('extract-ocr-hint')).toHaveCount(0);
  });

  test('#5910 OCR-recovered values get a verify-against-original banner', async ({ page }) => {
    // OCR turned a no-text scan into a `partial` result. Without this banner a
    // half-filled form reads as clean, which is worse than a blank one.
    const ocrPartial = {
      documents: [
        {
          filename: 'ocr_partial.pdf',
          outcome: 'partial',
          diagnostics: { no_text_subkind: 'reprinted_vector', ocr_used: true },
          fields: [
            { key: 'adress', value: 'Exempelgatan 13', confidence: 'uncertain', source_page: 1, note: 'OCR' },
            { key: 'kommun', value: 'Exempelby', confidence: 'uncertain', source_page: 1, note: 'OCR' },
          ],
        },
      ],
      operator_defaults: {},
    };

    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: ocrPartial });
    await walkToReview(page);

    const ocrHint = page.getByTestId('extract-ocr-hint');
    await expect(ocrHint).toBeVisible();
    await expect(ocrHint).toContainText(/OCR/i);
    await expect(ocrHint).toContainText(/kontrollera/i);
    await expect(ocrHint).toContainText('ocr_partial.pdf');
    // It recovered two values, so it is NOT "unreadable" — the "no values could
    // be read" banner must not print over a form that has them (#5910).
    await expect(page.getByTestId('extract-warning')).toHaveCount(0);
    // ...and an OCR partial is not a digital partial — no missing-field banner.
    await expect(page.getByTestId('extract-incomplete-warning')).toHaveCount(0);
  });

  test('#5919 a commander timeout names slowness and keeps the upload step for a retry', async ({ page }) => {
    // The proxy answers 504 when OCR-era extraction runs past its deadline
    // (jenny's user-reported 502). The client must say "took too long", not the
    // generic "Misslyckades att extrahera" that reads as "your file was refused".
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, {
      extractStatus: 504,
      extractErrorBody: {
        error: {
          message:
            'Underlaget tog för lång tid att läsa. Skannade PDF:er kan ta upp till en minut — försök igen.',
        },
      },
    });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    const err = page.locator('.error-text');
    await expect(err).toBeVisible();
    await expect(err).toContainText(/lång tid/i);
    await expect(err).not.toContainText(/Misslyckades att extrahera/);
    // Stays on the upload step so the exact same file can be retried once load
    // clears — the whole point is that this was a slow success, not a refusal.
    await expect(page.getByRole('button', { name: /Extrahera värden/ })).toBeVisible();
  });

  test('#5925 a 401 on extract routes to login with a session-expired notice, not a retry', async ({ page }) => {
    // A logged-out member's upload 401s. It must NOT reach the timeout/retry
    // message (retrying without a session fails forever) — the 401 interceptor
    // takes them to login and says the session ended.
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, {
      extractStatus: 401,
      extractErrorBody: { error: { message: 'unauthorized' } },
    });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    // Lands on login, carrying the return path, and says the session expired —
    // never the "Servern svarade inte. Försök igen." retry trap.
    await expect(page).toHaveURL(/\/login\?.*expired=1/);
    await expect(page.locator('.session-expired-notice')).toContainText(/session har gått ut/i);
    await expect(page.locator('body')).not.toContainText(/Servern svarade inte/);
  });

  test('#5925 a member with no session reaching the tool lands on login, not the tool', async ({ page }) => {
    // The route guard must send a visitor with no cached identity to login
    // (carrying the target), rather than rendering a tool every action will fail.
    await page.addInitScript(() => {
      try {
        localStorage.removeItem('user_role');
        localStorage.removeItem('user_name');
      } catch { /* private mode */ }
    });
    await page.goto('/member/personal/valuation-statement');
    await expect(page).toHaveURL(/\/login\?.*redirect=/);
    await expect(page.locator('h1', { hasText: 'Värdeutlåtande' })).toHaveCount(0);
  });

  test('#5919 a non-timeout extract failure keeps the generic failure framing', async ({ page }) => {
    // A genuine 502 (commander down) is NOT slowness — it must stay the generic
    // message, so the 504 slowness copy stays specific to the timeout it names.
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, {
      extractStatus: 502,
      extractErrorBody: { error: { message: 'Commander service unavailable' } },
    });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    const err = page.locator('.error-text');
    await expect(err).toBeVisible();
    await expect(err).toContainText(/Misslyckades att extrahera/);
    await expect(err).not.toContainText(/lång tid/i);
  });

  test('#5972/#5979 two files dispatch as two separate async submits, one per file', async ({ page }) => {
    // #5969: a single combined request had to outlive the SUM of both files'
    // extraction and the ~100s edge cut it. The fix sends one request per file;
    // #5979 makes each an async submit (extract-async) so a single long file also
    // survives. Here: two files → two separate submits.
    await seedTrustedSessionAs(page, 'jenny');
    const submitBodies: string[] = [];
    page.on('request', r => {
      if (/valuation-statement\/extract-async$/.test(r.url())) submitBodies.push(r.postData() ?? '');
    });
    await installCommanderMocks(page);
    await walkToReview(page); // uploads both fixtures, waits for the review step

    // Two files → two separate async submits (not one combined request).
    expect(submitBodies).toHaveLength(2);
    // Each submit carried exactly one file, and between them both files were sent.
    const names = submitBodies
      .flatMap(b => [...b.matchAll(/filename="([^"]+)"/g)].map(m => m[1]))
      .sort();
    for (const b of submitBodies) {
      expect([...b.matchAll(/filename="([^"]+)"/g)]).toHaveLength(1);
    }
    expect(names).toEqual(['datavardering.pdf', 'lgh_utdrag.pdf']);
  });

  test('#5972/#5979 one file failing keeps the other file’s result and names the failure', async ({ page }) => {
    // Per-file isolation over the async path: if one file's job/submit fails, its
    // failure is named and the succeeded file's extraction is NOT discarded (#5969).
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page);
    // Override the async submit (registered last, so it wins): datavardering gets a
    // job, lgh_utdrag times out (504) at submit.
    await page.route(/valuation-statement\/extract-async$/, async route => {
      const body = route.request().postData() ?? '';
      if (body.includes('datavardering.pdf')) {
        await route.fulfill({
          status: 202,
          contentType: 'application/json',
          body: JSON.stringify({ job_id: 'dv-job' }),
        });
      } else {
        await route.fulfill({
          status: 504,
          contentType: 'application/json',
          body: JSON.stringify({ error: { message: 'Underlaget tog för lång tid att läsa.' } }),
        });
      }
    });
    // The datavardering job completes with its document.
    await page.route(/valuation-statement\/jobs\/[^/?]+$/, async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'done',
          result: {
            documents: [{
              filename: 'datavardering.pdf',
              fields: [
                { key: 'source_class', value: 'datavardering', confidence: 'confident', source_page: 1 },
                { key: 'marknadsvarde_kr', value: '3050000', confidence: 'uncertain', source_page: 3 },
              ],
            }],
            operator_defaults: OPERATOR_DEFAULTS,
          },
          error: null,
        }),
      });
    });

    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    // Review still opens (the succeeded file), with a banner naming the failed
    // file and why — the other file's result is not thrown away.
    await expect(page.getByRole('heading', { name: /Granska och justera/ }))
      .toBeVisible({ timeout: 15_000 });
    const warn = page.getByTestId('file-failures-warning');
    await expect(warn).toBeVisible();
    await expect(warn).toContainText('lgh_utdrag.pdf');
    await expect(warn).toContainText(/lång tid/i);
    await expect(page.locator('body')).not.toContainText(/Servern svarade inte/);
  });

  test('#5979 a job that completes via polling reaches the merged review', async ({ page }) => {
    // The async happy path: submit → poll → done → merge. Asserts the client hits
    // extract-async and the jobs poll, then renders the review.
    await seedTrustedSessionAs(page, 'jenny');
    let sawSubmit = false;
    let sawPoll = false;
    page.on('request', r => {
      if (/valuation-statement\/extract-async$/.test(r.url())) sawSubmit = true;
      if (/valuation-statement\/jobs\//.test(r.url())) sawPoll = true;
    });
    await installCommanderMocks(page);
    await walkToReview(page);
    expect(sawSubmit).toBe(true);
    expect(sawPoll).toBe(true);
  });

  test('#5979 a failed async job names the file, never the bare catch-all', async ({ page }) => {
    // A job that crashes server-side surfaces as a named failure, not the opaque
    // "Servern svarade inte".
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { jobFails: true });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();
    // Every file's job failed → back to the upload step with a named error.
    const err = page.locator('.error-text');
    await expect(err).toBeVisible({ timeout: 15_000 });
    await expect(err).toContainText(/misslyckades|avvisades/i);
    await expect(page.locator('body')).not.toContainText(/Servern svarade inte/);
  });

  test('#5979 falls back to sync /extract when the server has no async route', async ({ page }) => {
    // Graceful fallback (#5920 pattern): an older server without extract-async
    // 404s the submit; the client falls back to sync /extract and still reaches
    // the review, so the feature is never dark.
    await seedTrustedSessionAs(page, 'jenny');
    let sawSyncExtract = false;
    page.on('request', r => {
      if (/valuation-statement\/extract$/.test(r.url())) sawSyncExtract = true;
    });
    await installCommanderMocks(page, { asyncUnsupported: true });
    await walkToReview(page);
    expect(sawSyncExtract).toBe(true);
  });

  test('#7730 a second document of the same source_class contributes the fields the first one missed', async ({ page }) => {
    // Two documents can share a source_class (e.g. a prose BR värdeutlåtande and
    // a UC-BR bostadsvärdering both classify as 'datavardering', #5680 c32472).
    // hydrateReview used to pick the class's FIRST document only (`.find`), so a
    // second document's fields were invisible even when the first one had none —
    // identical in shape to the unclassified-document drop #5947 fixed. Fixture:
    // doc A has objekt/kommun but no adress or date; doc B has a DIFFERENT
    // objekt/kommun (proving doc A's still wins — class-priority order, not
    // latest-wins) plus the adress and date doc A lacks (proving they now merge
    // in rather than being dropped).
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, {
      extractResponse: {
        documents: [
          {
            filename: 'datavardering_a.pdf',
            fields: [
              { key: 'source_class', value: 'datavardering', confidence: 'confident', source_page: 1 },
              { key: 'property_shape', value: 'bostadsratt', confidence: 'confident', source_page: 1 },
              { key: 'objekt', value: 'LGH 1001 Brf Exempel A (111111-1111)', confidence: 'confident', source_page: 1 },
              { key: 'objekt_short', value: 'LGH 1001 Brf Exempel A', confidence: 'confident', source_page: 1 },
              { key: 'kommun', value: 'Göteborg', confidence: 'confident', source_page: 1 },
              { key: 'adress', value: null, confidence: 'not_found', source_page: null },
              { key: 'document_date', value: null, confidence: 'not_found', source_page: null },
              { key: 'marknadsvarde_kr', value: null, confidence: 'not_found', source_page: null },
              { key: 'intervall_kr', value: null, confidence: 'not_found', source_page: null },
            ],
          },
          {
            filename: 'datavardering_b.pdf',
            fields: [
              { key: 'source_class', value: 'datavardering', confidence: 'confident', source_page: 1 },
              { key: 'objekt', value: 'LGH 9999 Brf Annan B (222222-2220)', confidence: 'confident', source_page: 1 },
              { key: 'objekt_short', value: 'LGH 9999 Brf Annan B', confidence: 'confident', source_page: 1 },
              { key: 'kommun', value: 'Provmö', confidence: 'confident', source_page: 1 },
              { key: 'adress', value: 'Andra vägen 42', confidence: 'confident', source_page: 2 },
              { key: 'document_date', value: '2026-05-10', confidence: 'confident', source_page: 1 },
              { key: 'marknadsvarde_kr', value: null, confidence: 'not_found', source_page: null },
              { key: 'intervall_kr', value: null, confidence: 'not_found', source_page: null },
            ],
          },
        ],
        operator_defaults: OPERATOR_DEFAULTS,
      },
    });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles([
      { name: 'datavardering_a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') },
      { name: 'datavardering_b.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') },
    ]);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();
    await expect(page.getByRole('heading', { name: new RegExp(REVIEW_LEGEND) })).toBeVisible({
      timeout: 15_000,
    });

    // Doc A had both objekt and kommun — class-priority order keeps the FIRST
    // same-class document's value, not doc B's (this is a merge, not latest-wins).
    const objektInput = page.locator('.field-row', { hasText: /^Objekt$/ }).locator('input');
    await expect(objektInput).toHaveValue('LGH 1001 Brf Exempel A (111111-1111)');
    const kommunInput = page.locator('.field-row', { hasText: /^Kommun/ }).locator('input');
    await expect(kommunInput).toHaveValue('Göteborg');

    // Doc A had no adress or date — doc B's values now surface instead of being
    // silently dropped (the bug: today's `.find()` never looks past doc A).
    const adressInput = page.locator('.field-row', { hasText: /^Adress/ }).locator('input');
    await expect(adressInput).toHaveValue('Andra vägen 42');
    const dvDateInput = page.locator('.field-row', { hasText: /^Datavärdering/ }).locator('input');
    await expect(dvDateInput).toHaveValue('2026-05-10');
  });

  test('#5912 a digital partial names the missed field as an extraction gap', async ({ page }) => {
    // Recognised document, read some values, missed an expected one, no OCR.
    // #5910 stopped calling it "unreadable" (it has values) and it is not OCR,
    // so without this banner the empty field looks like the document lacks it.
    const digitalPartial = {
      documents: [
        {
          filename: 'digital_partial.pdf',
          outcome: 'partial',
          diagnostics: { ocr_used: false, missed_expected_slots: ['marknadsvarde_kr'] },
          fields: [
            { key: 'adress', value: 'Exempelgatan 1', confidence: 'confident', source_page: 1 },
            { key: 'kommun', value: 'Lund', confidence: 'confident', source_page: 1 },
            { key: 'objekt', value: 'LGH 1', confidence: 'confident', source_page: 1 },
            { key: 'upplatelseform', value: 'Bostadsrätt', confidence: 'confident', source_page: 1 },
            { key: 'marknadsvarde_kr', value: null, confidence: 'not_found', source_page: null },
          ],
        },
      ],
      operator_defaults: {},
    };

    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: digitalPartial });
    await walkToReview(page);

    const hint = page.getByTestId('extract-incomplete-hint');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('digital_partial.pdf');
    await expect(hint).toContainText('Marknadsvärde'); // the missed slot, named
    await expect(hint).toContainText(/inte för att underlaget saknar dem/i);
    // The other two banners must NOT fire — no document renders two at once.
    await expect(page.getByTestId('extract-warning')).toHaveCount(0);
    await expect(page.getByTestId('extract-ocr-warning')).toHaveCount(0);
  });

  test('#5912 no document renders two of the three banners at once', async ({ page }) => {
    // One doc per banner class, in a single batch: unreadable (0 filled),
    // OCR-recovered (ocr_used + filled), digital-incomplete (non-OCR + filled +
    // missed slot). Each must light exactly one banner, none two.
    const mixed = {
      documents: [
        {
          filename: 'blank.pdf', outcome: 'no_text',
          diagnostics: { no_text_subkind: 'raster_scan', ocr_used: true },
          fields: [{ key: 'adress', value: null, confidence: 'not_found', source_page: null }],
        },
        {
          filename: 'ocr.pdf', outcome: 'partial',
          diagnostics: { no_text_subkind: 'reprinted_vector', ocr_used: true },
          fields: [{ key: 'adress', value: 'A', confidence: 'uncertain', source_page: 1 }],
        },
        {
          filename: 'digital.pdf', outcome: 'partial',
          diagnostics: { ocr_used: false, missed_expected_slots: ['kommun'] },
          fields: [
            { key: 'adress', value: 'B', confidence: 'confident', source_page: 1 },
            { key: 'kommun', value: null, confidence: 'not_found', source_page: null },
          ],
        },
      ],
      operator_defaults: {},
    };

    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: mixed });
    await walkToReview(page);

    // All three banners present (one per class), but each names only its own file.
    // The unreadable banner names its file in the lead, not the hint.
    await expect(page.getByTestId('extract-warning')).toContainText('blank.pdf');
    await expect(page.getByTestId('extract-warning')).not.toContainText(/ocr\.pdf|digital\.pdf/);
    await expect(page.getByTestId('extract-ocr-hint')).toContainText('ocr.pdf');
    await expect(page.getByTestId('extract-ocr-hint')).not.toContainText(/blank\.pdf|digital\.pdf/);
    await expect(page.getByTestId('extract-incomplete-hint')).toContainText('digital.pdf');
    await expect(page.getByTestId('extract-incomplete-hint')).not.toContainText(/blank\.pdf|ocr\.pdf/);
  });

  test('falls back to counting fields when the server sends no outcome', async ({ page }) => {
    // An older commander than this client: no `outcome` on the document. The
    // notice must still fire, or shipping the two repos in either order leaves
    // a window where the blank form is silent again.
    const withoutOutcome = {
      documents: [{ ...NOTHING_EXTRACTED.documents[0] }],
      operator_defaults: {},
    };
    delete withoutOutcome.documents[0].outcome;

    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractResponse: withoutOutcome });
    await walkToReview(page);

    await expect(page.getByTestId('extract-warning')).toBeVisible();
    // No `outcome` to key on: this must stay the generic report-type
    // caution, never the scan-specific one.
    await expect(page.getByTestId('extract-warning-hint')).toContainText(/rätt rapporttyp/i);
  });

  test('does not widen the review step on a phone', async ({ page }) => {
    // The filename is one unbreakable token in a flex row, and flex items do
    // not shrink below their content by default. The first cut of this block
    // pushed the document to 460px against a 390px viewport and shifted the
    // whole review step off-centre — clipped on both edges.
    //
    // The assertion is differential rather than an absolute width, because the
    // step already overflows this viewport by ~30px on main: what must not
    // change is that the warning adds nothing to it. The existing #992 bounds
    // test cannot catch this — it runs the default mock, where this block
    // never renders.
    await page.setViewportSize({ width: 390, height: 844 });
    await seedTrustedSessionAs(page, 'jenny');

    await installCommanderMocks(page);
    await walkToReview(page);
    const withoutWarning = await page.evaluate(() => document.documentElement.scrollWidth);
    await expect(page.getByTestId('extract-warning')).toHaveCount(0);

    await page.reload();
    await installCommanderMocks(page, { extractResponse: NOTHING_EXTRACTED });
    await walkToReview(page);
    await expect(page.getByTestId('extract-warning')).toBeVisible();
    const withWarning = await page.evaluate(() => document.documentElement.scrollWidth);

    expect(withWarning).toBeLessThanOrEqual(withoutWarning);
  });

  test('stays out of the way when the extractor read the documents', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page);
    await walkToReview(page);

    await expect(page.getByTestId('extract-warning')).toHaveCount(0);
  });
});

test.describe('#5914 manual data-entry route', () => {
  test('cold Skapa tab, zero files: reach the review form, fill by hand, generate', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page);
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await expect(page.locator('h1', { hasText: 'Värdeutlåtande' })).toBeVisible();

    // With no file uploaded, extract is blocked but manual entry is NOT — that
    // is the whole point, so it cannot share the uploadedFiles.length guard.
    await expect(page.getByRole('button', { name: /Extrahera värden/ })).toBeDisabled();
    const manual = page.getByTestId('manual-entry');
    await expect(manual).toBeVisible();
    await expect(manual).toBeEnabled();

    await manual.click();

    // Jumps straight to review, skipping the extracting step.
    await expect(page.getByRole('heading', { name: /Granska och justera/ })).toBeVisible();

    // operator_defaults still populate their slots — "no source document", not
    // "no defaults".
    const ort = page.locator('.field-row', { hasText: /^Ort/ }).locator('input');
    await expect(ort).toHaveValue('Exempelby');

    // A doc-derived slot starts empty and is never 'confident' — nothing was
    // extracted for it.
    const adressRow = page.locator('.field-row', { hasText: /^Adress/ });
    await expect(adressRow.locator('input')).toHaveValue('');
    await expect(adressRow).not.toHaveClass(/confident/);

    // Typing marks it manual — a hand-typed figure is never rendered as though
    // a document produced it.
    await adressRow.locator('input').fill('Exempelgatan 1');
    await expect(adressRow).toHaveClass(/\bmanual\b/);

    // Generate produces the värdeutlåtande, same artifact as the extracted path.
    await page.getByRole('button', { name: /Generera värdeutlåtande/ }).click();
    await expect(page.getByRole('heading', { name: /Klart/ })).toBeVisible({ timeout: 15_000 });
  });

  test('no extraction banners on a manual review — there is no document to describe', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page);
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.getByTestId('manual-entry').click();
    await expect(page.getByRole('heading', { name: /Granska och justera/ })).toBeVisible();

    // extractedDocs is empty, so none of the #5907/#5910/#5912 banners fire.
    await expect(page.getByTestId('extract-warning')).toHaveCount(0);
    await expect(page.getByTestId('extract-ocr-warning')).toHaveCount(0);
    await expect(page.getByTestId('extract-incomplete-warning')).toHaveCount(0);
  });
});

test.describe('#5915 OCR announcement + estimate on the extract step', () => {
  const PDF_UPLOAD = PDF_UPLOAD_PAYLOAD;

  test('an OCR upload announces scanning and an estimate, not the generic phases', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    // The extract is held open until the status has been read (system_3 #13719).
    let release!: () => void;
    const extractGate = new Promise<void>((r) => (release = r));
    await installCommanderMocks(page, {
      decideResponse: {
        documents: [{ filename: 'scan.pdf', ocr_required: true, no_text_subkind: 'reprinted_vector', page_count: 3, estimated_ocr_seconds: 24 }],
        any_ocr_required: true,
        estimated_seconds: 24,
      },
      extractGate,
      extractResponse: {
        documents: [{ filename: 'scan.pdf', outcome: 'partial', diagnostics: { ocr_used: true, no_text_subkind: 'reprinted_vector' }, fields: [{ key: 'adress', value: 'X', confidence: 'uncertain', source_page: 1 }] }],
        operator_defaults: {},
      },
    });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    const status = page.locator('.progress-status');
    await expect(status).toContainText(/skannar/i);
    await expect(status).toContainText(/OCR/i);
    await expect(status).toContainText(/\d+\s*s/); // an estimate in seconds
    await expect(status).not.toContainText(/Läser PDF-filer/);

    release();
    await expect(page.getByRole('heading', { name: /Granska och justera/ })).toBeVisible({ timeout: 10_000 });
  });

  test('a digital upload shows the generic phases, no scanning message', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, {
      decideResponse: {
        documents: [{ filename: 'digital.pdf', ocr_required: false, no_text_subkind: null, page_count: 1, estimated_ocr_seconds: 0 }],
        any_ocr_required: false,
        estimated_seconds: 0,
      },
      extractDelayMs: 1800,
    });
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    const status = page.locator('.progress-status');
    await expect(status).not.toContainText(/skannar|OCR/i);
    await expect(page.getByRole('heading', { name: /Granska och justera/ })).toBeVisible({ timeout: 10_000 });
  });
});

test.describe('#5915 /decide fallback (old commander)', () => {
  test('a 404 from /decide falls back to the generic phases, never a half-init OCR banner, and extract still proceeds', async ({ page }) => {
    await seedTrustedSessionAs(page, 'jenny');
    await installCommanderMocks(page, { extractDelayMs: 1800 });
    // An older commander has no /decide: 404 the pre-flight. Registered AFTER
    // installCommanderMocks so it wins (page.route is LIFO). This is the
    // old-commander + new-client deploy window (#5915 c33972/manager c24256):
    // the catch must leave the spinner in its pre-#5915 (generic) state, not a
    // half-initialised OCR announcement — pinned distinctly, not by equivalence
    // to the digital-path test.
    await page.route(/\/api\/commander\/valuation-statement\/decide$/, route =>
      route.fulfill({ status: 404, body: '' }),
    );
    await page.goto('/member/personal/valuation-statement');
    await dismissMobileSidebarIfPresent(page);
    await page.locator('input[type="file"]').setInputFiles(PDF_UPLOAD_PAYLOAD);
    await page.getByRole('button', { name: /Extrahera värden/ }).click();

    const status = page.locator('.progress-status');
    await expect(status).not.toContainText(/skannar|OCR/i);
    // Extraction still completes into review — the 404 never blocks getting values.
    await expect(page.getByRole('heading', { name: /Granska och justera/ })).toBeVisible({ timeout: 10_000 });
  });
});
