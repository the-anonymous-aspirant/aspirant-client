import pdfVfs from 'pdfmake/build/vfs_fonts.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Page, Route } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const goldenDocx = readFileSync(
  path.join(here, '..', 'fixtures', 'golden', 'vardeutlatande.golden.docx'),
);

/** Minimal byte-valid PDF — enough for `application/pdf` MIME detection. */
export const GOLDEN_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\n' +
    'xref\n0 4\ntrailer<</Size 4/Root 1 0 R>>\n%%EOF\n',
);

export const GOLDEN_DOCX: Buffer = goldenDocx;

/** Operator-defaults block that #879 surfaces in the review step pre-fill. */
export const OPERATOR_DEFAULTS = {
  ort: 'Exempelby',
  maklare_namn: 'Testa Testsson',
  maklare_titel: 'Auktoriserad mäklare',
  foretag: 'Exempel Mäkleri AB',
  likviditet: 'god',
};

/** Structured comparable-sales row — #878 column-table render. */
const COMPARABLE_ROWS = [
  {
    forening: 'Brf Exempelviken',
    area_m2: '62,5',
    balkong: 'ja',
    avgift_kr_manad: '3450',
    arsavgift_kr: '41400',
    pris_kr: '3100000',
    pris_per_m2: '49600',
    salj_datum: '2026-04-12',
  },
  {
    forening: 'Brf Exempelbryggan',
    area_m2: '58',
    balkong: 'nej',
    avgift_kr_manad: '3120',
    arsavgift_kr: '37440',
    pris_kr: '2925000',
    pris_per_m2: '50431',
    salj_datum: '2026-03-30',
  },
];

/** Extract response that drives the review step the spec asserts against.
 *  Confidence mix is deliberate so each .field-row.{bucket} class appears:
 *  the lgh_utdrag PDF feeds 'confident' identifier slots, the datavardering
 *  PDF feeds 'uncertain' appraisal slots, operator-defaulted slots paint
 *  'manual', and unfed slots (bilder_note, fastighetsutdrag_date) stay
 *  'not_found'. Field shape follows the #1113 field-first contract — each
 *  PDF surfaces the full slot set; per-PDF source_class routes the date
 *  rows. */
const EXTRACT_RESPONSE = {
  documents: [
    {
      filename: 'lgh_utdrag.pdf',
      fields: [
        { key: 'source_class', value: 'lagenhetsforteckning', confidence: 'confident', source_page: 1 },
        { key: 'property_shape', value: 'bostadsratt', confidence: 'confident', source_page: 1 },
        { key: 'objekt', value: 'LGH 1001 Brf Exempel (769600-0000)', confidence: 'confident', source_page: 1 },
        { key: 'objekt_short', value: 'LGH 1001 Brf Exempel', confidence: 'confident', source_page: 1 },
        { key: 'adress', value: 'Exempelgatan 1', confidence: 'confident', source_page: 2 },
        { key: 'kommun', value: 'Exempelby', confidence: 'confident', source_page: 2 },
        { key: 'upplatelseform', value: 'Bostadsrätt', confidence: 'confident', source_page: 1 },
        { key: 'document_date', value: '2026-06-01', confidence: 'confident', source_page: 1 },
        { key: 'marknadsvarde_kr', value: null, confidence: 'not_found', source_page: null },
        { key: 'intervall_kr', value: null, confidence: 'not_found', source_page: null },
      ],
    },
    {
      filename: 'datavardering.pdf',
      fields: [
        { key: 'source_class', value: 'datavardering', confidence: 'confident', source_page: 1 },
        { key: 'property_shape', value: 'bostadsratt', confidence: 'confident', source_page: 1 },
        { key: 'objekt', value: 'LGH 1001 Brf Exempel (769600-0000)', confidence: 'uncertain', source_page: 1 },
        { key: 'objekt_short', value: 'LGH 1001 Brf Exempel', confidence: 'uncertain', source_page: 1 },
        { key: 'adress', value: 'Exempelgatan 1', confidence: 'uncertain', source_page: 1 },
        { key: 'kommun', value: 'Exempelby', confidence: 'uncertain', source_page: 1 },
        { key: 'upplatelseform', value: 'Bostadsrätt', confidence: 'uncertain', source_page: 1 },
        { key: 'marknadsvarde_kr', value: '3050000', confidence: 'uncertain', source_page: 3 },
        { key: 'intervall_kr', value: '50000', confidence: 'uncertain', source_page: 3 },
        { key: 'document_date', value: '2026-05-20', confidence: 'confident', source_page: 1 },
      ],
      comparable_sales: COMPARABLE_ROWS,
    },
  ],
  operator_defaults: OPERATOR_DEFAULTS,
};

export interface InstallOpts {
  /** Override the body of POST /generate?format=pdf (default: minimal PDF). */
  pdfBody?: Buffer;
  /** Override the body of POST /generate (no format) (default: golden docx). */
  docxBody?: Buffer;
  /** Force PDF route to 503 so the client falls back to docx. */
  pdfReturns503?: boolean;
  /** Delay /extract response in ms, holding the per-file spinner on screen. */
  extractDelayMs?: number;
  /** Hold /extract and /extract-async unanswered until this settles, so a test
   *  that samples the extracting step opens it only once it has looked. A
   *  fixed delay can close before a loaded run has sampled (system_3 #13719). */
  extractGate?: Promise<void>;
  /** Replace the whole /extract body (e.g. a run that recognised nothing). */
  extractResponse?: unknown;
  /** Force the /extract status (default 200). 504 = commander timed out (#5919);
   *  pair with extractErrorBody for the server's error envelope. */
  extractStatus?: number;
  /** Body for a non-200 /extract (the server's {error:{message}} envelope). */
  extractErrorBody?: unknown;
  /** Replace the /decide pre-flight body (#5915). Default: no OCR required. */
  decideResponse?: unknown;
  /** Delay /generate response in ms, holding the full spinner on screen. */
  generateDelayMs?: number;
  /** Force /generate's status (default 200), for both the docx and pdf
   *  requests alike — commander validates before it renders either format,
   *  so a real rejection answers both the same way. Pair with
   *  generateErrorBody; default body is FastAPI's own {"detail": ...}
   *  shape (#9439), not the {error:{message}} envelope some other
   *  commander routes use. */
  generateStatus?: number;
  /** Body for a non-200 /generate (default: {"detail": "error"}). */
  generateErrorBody?: unknown;
  /** #5979: GET /jobs/:id returns status=failed (the async job crashed). */
  jobFails?: boolean;
  /** #5979: POST /extract-async 404s, so the client falls back to sync /extract
   *  (the #5920 graceful-fallback path against an older server). */
  asyncUnsupported?: boolean;
}

/** Install routes for every backend endpoint the Värdeutlåtande view calls.
 *  Each test starts from a clean review-form state seeded by the fixed
 *  EXTRACT_RESPONSE; per-test overrides go through `opts`.
 *
 *  Routes are matched LIFO — most-recently-registered wins — so the
 *  noise-suppressing catch-all is installed FIRST and the specific handlers
 *  added after it take precedence. */
export async function installCommanderMocks(page: Page, opts: InstallOpts = {}): Promise<void> {
  // Vuetify's asset loaders and other background calls hit /api/* via the
  // vite proxy, which has nothing to forward to in the e2e env. Stub them
  // to a 204 so the WebServer log stays readable when a real failure
  // surfaces — but register BEFORE the specific handlers so they win.
  await page.route(/\/api\//, async (route: Route) => {
    await route.fulfill({ status: 204, body: '' });
  });

  // page.route's URL glob matches path + query as one string; "?" is a
  // single-char wildcard in globs, so a regex is the safer match anchor for
  // endpoints that vary by query string.
  // #5972: the client now sends ONE /extract request per uploaded file (so the
  // ~100s Cloudflare edge cuts one file, not the batch). Model that faithfully —
  // return, per request, the pool documents whose filename matches the file in
  // THIS request's multipart body. A custom fixture whose doc filenames match no
  // uploaded file (the #5362/#5912 scenario bodies) is delivered once, on the
  // first request, so per-file dispatch collects it exactly once rather than N×.
  let extractSeq = 0;
  // Shared per-request document selection (#5972): return the pool docs whose
  // filename matches the file in THIS request; a custom fixture whose filenames
  // match no uploaded file is delivered once (first request) so per-file dispatch
  // collects it exactly once. Used by both sync /extract and async /extract-async.
  const selectDocs = (posted: string) => {
    const pool = (opts.extractResponse ?? EXTRACT_RESPONSE) as {
      documents?: Array<{ filename?: string }>;
      operator_defaults?: unknown;
    };
    const poolDocs = pool.documents ?? [];
    const uploaded = [...posted.matchAll(/filename="([^"]+)"/g)].map(m => m[1]);
    let docs = poolDocs.filter(d => d.filename != null && uploaded.includes(d.filename));
    const seq = extractSeq++;
    if (docs.length === 0) docs = seq === 0 ? poolDocs : [];
    return { documents: docs, operator_defaults: pool.operator_defaults ?? OPERATOR_DEFAULTS };
  };

  // Sync /extract — kept for the graceful fallback (older server) and direct use.
  await page.route(/\/api\/commander\/valuation-statement\/extract$/, async (route: Route) => {
    if (opts.extractDelayMs) {
      await new Promise(resolve => setTimeout(resolve, opts.extractDelayMs));
    }
    if (opts.extractGate) await opts.extractGate;
    const status = opts.extractStatus ?? 200;
    if (status !== 200) {
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(opts.extractErrorBody ?? { error: { message: 'error' } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(selectDocs(route.request().postData() ?? '')),
    });
  });

  // #5979: async extraction. POST /extract-async captures the file's result under
  // a job id; GET /jobs/:id serves it. `extractStatus`/`extractErrorBody` apply to
  // the SUBMIT (so the existing 504/502/401 error tests exercise the same client
  // error handling on the async path), `asyncUnsupported` 404s the submit (the
  // fallback path), and `jobFails` makes the poll return a failed job.
  const jobs = new Map<string, unknown>();
  let jobSeq = 0;
  await page.route(/\/api\/commander\/valuation-statement\/extract-async$/, async (route: Route) => {
    if (opts.extractDelayMs) {
      await new Promise(resolve => setTimeout(resolve, opts.extractDelayMs));
    }
    if (opts.extractGate) await opts.extractGate;
    if (opts.asyncUnsupported) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'Not Found' }) });
      return;
    }
    const status = opts.extractStatus ?? 200;
    if (status !== 200) {
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(opts.extractErrorBody ?? { error: { message: 'error' } }),
      });
      return;
    }
    const jobId = `job-${jobSeq++}`;
    jobs.set(jobId, selectDocs(route.request().postData() ?? ''));
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ job_id: jobId }) });
  });
  await page.route(/\/api\/commander\/valuation-statement\/jobs\/[^/?]+$/, async (route: Route) => {
    const id = route.request().url().split('/').pop()?.split('?')[0] ?? '';
    if (opts.jobFails) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'failed', result: null, error: 'extraheringen misslyckades' }) });
      return;
    }
    const result = jobs.get(id);
    if (result === undefined) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'Extraction job not found.' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'done', result, error: null }) });
  });

  // #5915: the pre-flight the client calls before /extract to announce OCR.
  // Default: no OCR (the fixed EXTRACT_RESPONSE docs are digital).
  await page.route(/\/api\/commander\/valuation-statement\/decide$/, async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        opts.decideResponse ?? { documents: [], any_ocr_required: false, estimated_seconds: 0 },
      ),
    });
  });

  await page.route(/\/api\/commander\/valuation-statement\/generate(\?.*)?$/, async (route: Route) => {
    const url = route.request().url();
    const isPdfRequest = url.includes('format=pdf');

    if (opts.generateDelayMs) {
      await new Promise(resolve => setTimeout(resolve, opts.generateDelayMs));
    }

    const status = opts.generateStatus ?? 200;
    if (status !== 200) {
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(opts.generateErrorBody ?? { detail: 'error' }),
      });
      return;
    }

    if (isPdfRequest) {
      if (opts.pdfReturns503) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { error_code: 'libreoffice_unavailable', message: 'PDF export unavailable' },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: { 'content-disposition': 'attachment; filename="vardeutlatande.pdf"' },
        body: opts.pdfBody ?? GOLDEN_PDF,
      });
      return;
    }

    // Fallback (no ?format=): the view requests the docx after a 503 on PDF.
    await route.fulfill({
      status: 200,
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      headers: { 'content-disposition': 'attachment; filename="vardeutlatande.docx"' },
      body: opts.docxBody ?? GOLDEN_DOCX,
    });
  });

  await page.route(/\/api\/commander\/valuation-statement\/operator-defaults$/, async (route: Route) => {
    if (route.request().method() === 'PUT') {
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    // GET mirrors the block /extract embeds — the source for manual entry (#5914).
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(OPERATOR_DEFAULTS),
    });
  });

  // ---------- processed-valuations store ('Tidigare värderingar' tab, #1154) ----------
  await installProcessedValuationsMocks(page);
}

/** In-memory seed store for the /processed* endpoints. Reset on every
 *  installCommanderMocks call so each test starts clean. Exposed so a
 *  test can seed rows via `seedProcessedRows([...])` or assert on
 *  `processedSeed.rows` after a wizard run. */
export const processedSeed: { rows: any[] } = { rows: [] };

export interface SeedRow {
  id?: string;
  name: string;
  input_files?: string[];
  extracted_values?: Record<string, unknown>;
  final_values?: Record<string, unknown>;
  was_manually_edited?: boolean;
  created_at?: string;
  updated_at?: string;
}

export function seedProcessedRows(rows: SeedRow[] = []) {
  const now = '2026-06-24T20:00:00Z';
  processedSeed.rows = rows.map((r, i) => ({
    id: r.id ?? `seed-${i + 1}`,
    name: r.name,
    input_files: r.input_files ?? [],
    extracted_values: r.extracted_values ?? {},
    final_values: r.final_values ?? {},
    was_manually_edited: r.was_manually_edited ?? false,
    created_at: r.created_at ?? now,
    updated_at: r.updated_at ?? now,
    created_by: null,
  }));
}

export async function installProcessedValuationsMocks(page: Page): Promise<void> {
  processedSeed.rows = [];

  // GET /export.csv must be matched BEFORE the /:id route — Playwright's
  // page.route is LIFO so the most-specific pattern is registered LAST
  // for priority, but we register .csv FIRST then the others on top.
  // Actually playwright's order: routes are matched in REGISTRATION order
  // (first match wins) — confirmed in docs. We register exact match → :id → collection.
  await page.route(/\/api\/commander\/valuation-statement\/processed\/export\.csv$/, async (route: Route) => {
    const rows = processedSeed.rows;
    const header = ['id', 'name', 'created_at', 'updated_at', 'was_manually_edited'];
    const body = [
      header.join(','),
      ...rows.map(r => header.map(k => String((r as any)[k])).join(',')),
    ].join('\n') + '\n';
    await route.fulfill({
      status: 200,
      contentType: 'text/csv; charset=utf-8',
      headers: { 'content-disposition': 'attachment; filename="processed_valuations.csv"' },
      body,
    });
  });

  await page.route(/\/api\/commander\/valuation-statement\/processed\/[^/?]+$/, async (route: Route) => {
    const url = new URL(route.request().url());
    const id = url.pathname.split('/').pop()!;
    const method = route.request().method();
    const idx = processedSeed.rows.findIndex(r => r.id === id);

    if (method === 'GET') {
      if (idx < 0) {
        await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(processedSeed.rows[idx]) });
      return;
    }
    if (method === 'PATCH') {
      if (idx < 0) {
        await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
        return;
      }
      const patch = JSON.parse(route.request().postData() || '{}');
      const row = processedSeed.rows[idx];
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.extracted_values !== undefined) row.extracted_values = patch.extracted_values;
      if (patch.final_values !== undefined) row.final_values = patch.final_values;
      row.was_manually_edited =
        JSON.stringify(row.final_values) !== JSON.stringify(row.extracted_values);
      row.updated_at = new Date().toISOString();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(row) });
      return;
    }
    if (method === 'DELETE') {
      if (idx >= 0) processedSeed.rows.splice(idx, 1);
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    await route.fallback();
  });

  await page.route(/\/api\/commander\/valuation-statement\/processed(\?.*)?$/, async (route: Route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: processedSeed.rows,
          total: processedSeed.rows.length,
          limit: 500,
          offset: 0,
        }),
      });
      return;
    }
    if (method === 'POST') {
      const body = JSON.parse(route.request().postData() || '{}');
      const id = body.id ?? `created-${processedSeed.rows.length + 1}`;
      const final = body.final_values ?? {};
      const extracted = body.extracted_values ?? {};
      const row = {
        id,
        name: body.name ?? `${new Date().toISOString().slice(0, 10)}_${(final as any).objekt_short ?? 'valuation'}`,
        input_files: body.input_files ?? [],
        extracted_values: extracted,
        final_values: final,
        was_manually_edited: JSON.stringify(final) !== JSON.stringify(extracted),
        created_by: body.created_by ?? null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      processedSeed.rows.unshift(row);
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(row) });
      return;
    }
    await route.fallback();
  });
}

// ---------- /api/jobs read+hide mocks (#1290 — /trusted/jobs overview) ----------

export interface JobSeedRow {
  id: string;
  title: string;
  source?: string;
  company?: string | null;
  canonical_url?: string;
  distance_km?: number | null;
  salary_min?: number | null;
  salary_max?: number | null;
  currency?: string | null;
  description_excerpt?: string | null;
  dedup_group_id?: string | null;
  is_hidden?: boolean;
  saved_at?: string | null;
  scraped_at?: string;
  last_seen_at?: string;
  seen_on_sites_count?: number;
}

export const jobsSeed: { rows: JobSeedRow[] } = { rows: [] };

export interface SourceSeedRow {
  source: string;
  flow_name?: string;
  board_url?: string | null;
  description?: string | null;
  proxy?: string | null;
  respect_robots?: boolean;
  last_run_at?: string | null;
  last_run_status?: string | null;
  row_count?: number;
}

export const jobsSourcesSeed: {
  sources: SourceSeedRow[];
  global_criteria: {
    whitelist_keywords: string[];
    blacklist_keywords: string[];
    max_distance_km: number;
    english_required: boolean;
    english_heuristic: string;
  };
} = {
  sources: [],
  global_criteria: {
    whitelist_keywords: ['barista', 'cleaner', 'server'],
    blacklist_keywords: ['senior', 'engineer'],
    max_distance_km: 10.0,
    english_required: true,
    english_heuristic:
      'Explicit English mention wins; otherwise stop-word ratio decides.',
  },
};

/** Operator-facing 'about me' block payload — mirrors the aspirant-browser
 *  GET /api/jobs/about response the JobsView renders above the sources
 *  panel (#1411-B6). */
export const jobsAboutSeed: {
  description: string;
  in_scope: string[];
  out_of_scope: string[];
} = {
  description:
    'English-speaking part-time service, creative, and hospitality jobs ' +
    'within 10 km of Parkaue 15, 10367 Berlin. No prior experience required.',
  in_scope: ['barista', 'cleaner', 'server', 'concierge', 'bartender'],
  out_of_scope: ['senior', 'engineer', 'manager', 'architect'],
};

export function seedJobsSources(rows: SourceSeedRow[] = []) {
  jobsSourcesSeed.sources = rows.map((r) => ({
    source: r.source,
    flow_name: r.flow_name ?? `jobs_${r.source}`,
    board_url: r.board_url ?? `https://example.com/${r.source}`,
    description: r.description ?? null,
    proxy: r.proxy ?? 'direct',
    respect_robots: r.respect_robots ?? true,
    last_run_at: r.last_run_at ?? null,
    last_run_status: r.last_run_status ?? null,
    row_count: r.row_count ?? 0,
  }));
}

export function seedJobsRows(rows: JobSeedRow[] = []) {
  const now = '2026-06-30T19:00:00Z';
  jobsSeed.rows = rows.map((r) => ({
    id: r.id,
    title: r.title,
    source: r.source ?? 'berlinstartupjobs.com',
    company: r.company ?? null,
    canonical_url: r.canonical_url ?? `https://example.com/jobs/${r.id}`,
    distance_km: r.distance_km ?? null,
    salary_min: r.salary_min ?? null,
    salary_max: r.salary_max ?? null,
    currency: r.currency ?? 'EUR',
    description_excerpt: r.description_excerpt ?? null,
    dedup_group_id: r.dedup_group_id ?? null,
    is_hidden: r.is_hidden ?? false,
    saved_at: r.saved_at ?? null,
    scraped_at: r.scraped_at ?? now,
    last_seen_at: r.last_seen_at ?? now,
    seen_on_sites_count: r.seen_on_sites_count ?? 1,
  }));
}

/** Install routes for GET /api/jobs and PATCH /api/jobs/{id}/hide backed by
 *  the in-memory `jobsSeed`. Filtering (q), sort, and pagination are
 *  honoured so the view's actual query parameters round-trip through the
 *  mocks. Hide flips is_hidden true on the seed row and drops it from
 *  future default reads.
 *
 *  Registered AFTER the noise-suppressing catch-all in installCommanderMocks
 *  (registration-order match means later wins in some Playwright versions —
 *  this helper assumes the caller has either skipped the catch-all or
 *  registers this AFTER it). */
export async function installJobsMocks(page: Page): Promise<void> {
  jobsSeed.rows = [];
  jobsSourcesSeed.sources = [];

  await page.route(/\/api\/jobs\/about$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(jobsAboutSeed),
    });
  });

  await page.route(/\/api\/jobs\/sources(\?.*)?$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        global_criteria: jobsSourcesSeed.global_criteria,
        sources: jobsSourcesSeed.sources.slice(),
      }),
    });
  });

  await page.route(/\/api\/jobs\/[^/]+\/hide$/, async (route: Route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    const id = url.pathname.split('/').slice(-2, -1)[0];
    const idx = jobsSeed.rows.findIndex((r) => r.id === id);
    if (idx < 0) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"job not found"}' });
      return;
    }
    jobsSeed.rows[idx].is_hidden = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(jobsSeed.rows[idx]),
    });
  });

  await page.route(/\/api\/jobs\/[^/]+\/save$/, async (route: Route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    const id = url.pathname.split('/').slice(-2, -1)[0];
    const idx = jobsSeed.rows.findIndex((r) => r.id === id);
    if (idx < 0) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"job not found"}' });
      return;
    }
    if (!jobsSeed.rows[idx].saved_at) {
      jobsSeed.rows[idx].saved_at = '2026-06-30T19:30:00Z';
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(jobsSeed.rows[idx]),
    });
  });

  await page.route(/\/api\/jobs(\?.*)?$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const sort = url.searchParams.get('sort') || 'distance';
    const page_ = parseInt(url.searchParams.get('page') || '1', 10);
    const perPage = parseInt(url.searchParams.get('per_page') || '25', 10);
    const includeHidden = url.searchParams.get('include_hidden') === 'true';
    const filter = url.searchParams.get('filter');

    let filtered = jobsSeed.rows.slice();
    if (!includeHidden) filtered = filtered.filter((r) => !r.is_hidden);
    if (filter === 'saved') filtered = filtered.filter((r) => !!r.saved_at);
    if (q) {
      filtered = filtered.filter((r) =>
        [r.title, r.company || '', r.description_excerpt || '']
          .some((s) => s.toLowerCase().includes(q))
      );
    }

    const cmpNullsLast = (a: number | null | undefined, b: number | null | undefined, asc: boolean) => {
      const an = a === null || a === undefined;
      const bn = b === null || b === undefined;
      if (an && bn) return 0;
      if (an) return 1;
      if (bn) return -1;
      return asc ? (a as number) - (b as number) : (b as number) - (a as number);
    };
    if (sort === 'distance') {
      filtered.sort((a, b) => cmpNullsLast(a.distance_km, b.distance_km, true) || a.id.localeCompare(b.id));
    } else if (sort === 'scraped_at') {
      filtered.sort((a, b) => (b.scraped_at || '').localeCompare(a.scraped_at || '') || a.id.localeCompare(b.id));
    } else if (sort === 'salary') {
      filtered.sort((a, b) => cmpNullsLast(a.salary_min, b.salary_min, false) || a.id.localeCompare(b.id));
    }

    const total = filtered.length;
    const start = (page_ - 1) * perPage;
    const slice = filtered.slice(start, start + perPage);

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ jobs: slice, total, page: page_, per_page: perPage }),
    });
  });
}

/** A seeded session is display state only, so nothing answers the sidebar's
 *  avatar read (GET /api/profile) for it. Before the unstubbed-call gate
 *  (#9234) the read reached the production backend, which 401'd it, and
 *  main.js's 401 handler cleared the seeded role, so the next guarded
 *  navigation landed on /login (#9194). Answer it as the seeded user. A spec's
 *  own /api/profile mock, registered after the seed, still wins (routes match
 *  most-recent first). */
async function answerSeededProfile(page: Page, username: string): Promise<void> {
  await page.route(/\/api\/profile$/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ username, avatar_url: '' }),
    }),
  );
}

/** Seed localStorage with a Trusted-role session so the router guard lets
 *  the view mount; called via addInitScript so it runs before any nav. */
export async function seedTrustedSession(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('user_role', 'Trusted');
    localStorage.setItem('user_name', 'e2e-tester');
  });
  await answerSeededProfile(page, 'e2e-tester');
}

/** A viewer-tier session (#5113-A3). Applications require a viewer login since
 *  D1, so a test that renders an application page needs at least this. A viewer
 *  reaches applications but NOT the member area or the member-gated games. */
export async function seedViewerSession(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('user_role', 'Viewer');
    localStorage.setItem('user_name', 'e2e-viewer');
  });
  await answerSeededProfile(page, 'e2e-viewer');
}

/** A Trusted session under a NAMED username. `seedTrustedSession` seeds the
 *  generic `e2e-tester`, which owns no personal app; since #4331 the /member
 *  index filters personal cards by owner, so a test that needs a personal card
 *  on the index has to be that app's owner (`vinoly` for Jobs and Invoices,
 *  `robert` for Pappas pushups and Pappas sit-ups, `jenny` for the other three —
 *  the map is in src/views/member/apps.js, derived from routes.go's owner
 *  constants). */
export async function seedTrustedSessionAs(page: Page, username: string): Promise<void> {
  await page.addInitScript((name) => {
    localStorage.setItem('user_role', 'Trusted');
    localStorage.setItem('user_name', name);
  }, username);
  await answerSeededProfile(page, username);
}

/** On mobile the sidebar starts visible on initial page load and overlays
 *  the route content, intercepting every click. checkMobile() only auto-
 *  hides on a *transition* into mobile (not on a fresh mobile mount), so
 *  the operator's normal first action is to tap the hamburger.
 *
 *  We click the hamburger rather than the overlay because .sidebar (one
 *  layer above the overlay) visually covers the left ~200px of the overlay
 *  (which is 100% wide), and Playwright's default click target is the
 *  element center — falling inside the sidebar. .mobile-menu-toggle sits one
 *  layer above the sidebar and stays clickable even when it is shown. All
 *  three are on the DS sticky layer, below --z-index-modal (#8407). A no-op
 *  on viewports where the toggle never renders (desktop). */
// Closes the mobile nav drawer if it is open. Since #9190 the drawer starts
// closed on a phone, so this is normally a no-op; it acts on the overlay, not
// the toggle, because clicking the toggle on a closed drawer would OPEN it.
export async function dismissMobileSidebarIfPresent(page: Page): Promise<void> {
  const overlay = page.locator('.mobile-overlay');
  if (await overlay.isVisible().catch(() => false)) {
    await page.locator('.mobile-menu-toggle').click();
    await overlay.waitFor({ state: 'hidden', timeout: 5_000 });
  }
}

// Opens the mobile nav drawer if it is closed, the way a user does: one tap on
// the menu toggle. A test of something IN the sidebar (the login strip, Logout)
// needs this on a phone, where the drawer starts closed (#9190).
export async function openMobileSidebarIfPresent(page: Page): Promise<void> {
  const toggle = page.locator('.mobile-menu-toggle');
  const overlay = page.locator('.mobile-overlay');
  if ((await toggle.isVisible().catch(() => false)) && !(await overlay.isVisible().catch(() => false))) {
    await toggle.click();
    await overlay.waitFor({ state: 'visible', timeout: 5_000 });
  }
}

// ---------- /api/browser-flows read+trigger mocks (#1445 — /admin/browser-flows) ----------

export interface BrowserFlowSeed {
  id: string;
  name: string;
  description?: string | null;
  owner_actor_id?: number | null;
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  flow_definition?: string;
  enabled?: boolean;
  robots_check_required?: boolean;
  headed?: boolean;
  created_at?: string;
}

export interface BrowserFlowRunSeed {
  id: string;
  flow_id: string;
  started_at: string;
  completed_at?: string | null;
  status: string;
  input_payload?: Record<string, unknown>;
  output_rows_count?: number;
  errors?: unknown[];
  proxy_used?: string | null;
  user_agent_used?: string | null;
  location_used?: string | null;
}

export interface BrowserFlowHealthSeed {
  flow_id: string;
  window: number;
  total_runs: number;
  success_rate: number;
  avg_duration_ms: number | null;
  rows_returned_trend: number[];
  last_failure: {
    id: string;
    status: string;
    started_at: string;
    completed_at: string | null;
    output_rows_count: number;
  } | null;
}

export const browserFlowsSeed: {
  flows: BrowserFlowSeed[];
  runs: BrowserFlowRunSeed[];
  health: Record<string, BrowserFlowHealthSeed>;
} = {
  flows: [],
  runs: [],
  health: {},
};

export function seedBrowserFlowHealth(flowId: string, health: Partial<BrowserFlowHealthSeed> = {}): void {
  browserFlowsSeed.health[flowId] = {
    flow_id: flowId,
    window: 20,
    total_runs: 0,
    success_rate: 0,
    avg_duration_ms: null,
    rows_returned_trend: [],
    last_failure: null,
    ...health,
  };
}

export interface BrowserFlowActionSeed {
  id: string;
  step_order: number;
  action_type: string;
  selector?: string | null;
  value?: string | null;
  succeeded: boolean;
  duration_ms?: number | null;
  error?: string | null;
}

export interface BrowserFlowOutputSeed {
  id: string;
  row_data: Record<string, unknown>;
  scraped_at: string;
  inserted_at?: string;
}

export const browserFlowRunDetailSeed: {
  actions: Record<string, BrowserFlowActionSeed[]>;
  outputs: Record<string, BrowserFlowOutputSeed[]>;
} = { actions: {}, outputs: {} };

export function seedBrowserFlowRunDetail(
  runId: string,
  actions: BrowserFlowActionSeed[],
  outputs: BrowserFlowOutputSeed[] = [],
): void {
  browserFlowRunDetailSeed.actions[runId] = actions;
  browserFlowRunDetailSeed.outputs[runId] = outputs;
}

export function seedBrowserFlows(flows: BrowserFlowSeed[]): void {
  browserFlowsSeed.flows = flows.map((f) => ({
    description: null,
    owner_actor_id: null,
    input_schema: {},
    output_schema: {},
    flow_definition: '',
    enabled: true,
    robots_check_required: true,
    headed: false,
    created_at: '2026-07-03T12:00:00Z',
    ...f,
  }));
}

export function seedBrowserFlowRuns(runs: BrowserFlowRunSeed[]): void {
  browserFlowsSeed.runs = runs.map((r) => ({
    completed_at: null,
    input_payload: {},
    output_rows_count: 0,
    errors: [],
    proxy_used: null,
    user_agent_used: null,
    location_used: null,
    ...r,
  }));
}

function lastRunSummary(flowId: string): unknown {
  const forFlow = browserFlowsSeed.runs.filter((r) => r.flow_id === flowId);
  if (!forFlow.length) return null;
  const newest = forFlow
    .slice()
    .sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  return {
    id: newest.id,
    status: newest.status,
    started_at: newest.started_at,
    completed_at: newest.completed_at,
    output_rows_count: newest.output_rows_count ?? 0,
  };
}

/** Install /api/browser-flows routes: list flows, list runs (paged), trigger,
 *  cancel. The seeded state is per-test; call `seedBrowserFlows`/`seedBrowserFlowRuns`
 *  in the test body before navigating. */
export async function installBrowserFlowsMocks(page: Page): Promise<void> {
  browserFlowsSeed.flows = [];
  browserFlowsSeed.runs = [];
  browserFlowsSeed.health = {};
  browserFlowRunDetailSeed.actions = {};
  browserFlowRunDetailSeed.outputs = {};

  await page.route(/\/api\/browser-flows\/[^/]+\/runs\/[^/]+$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    const parts = url.pathname.split('/');
    const runId = parts[parts.length - 1];
    const flowId = parts[parts.length - 3];
    const run = browserFlowsSeed.runs.find((r) => r.id === runId && r.flow_id === flowId);
    if (!run) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"run not found"}' });
      return;
    }
    const actions = browserFlowRunDetailSeed.actions[runId] || [];
    const outputs = browserFlowRunDetailSeed.outputs[runId] || [];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...run,
        actions: actions.map((a) => ({
          selector: null,
          value: null,
          duration_ms: null,
          error: null,
          ...a,
          run_id: runId,
        })),
        outputs: outputs.map((o) => ({
          inserted_at: o.scraped_at,
          ...o,
          run_id: runId,
        })),
      }),
    });
  });

  await page.route(/\/api\/browser-flows\/[^/]+\/health(\?.*)?$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    const parts = url.pathname.split('/');
    const flowId = parts[parts.length - 2];
    const flow = browserFlowsSeed.flows.find((f) => f.id === flowId);
    if (!flow) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"flow not found"}' });
      return;
    }
    const seeded = browserFlowsSeed.health[flowId];
    const windowSize = parseInt(url.searchParams.get('window') || '20', 10);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(seeded ?? {
        flow_id: flowId,
        window: windowSize,
        total_runs: 0,
        success_rate: 0,
        avg_duration_ms: null,
        rows_returned_trend: [],
        last_failure: null,
      }),
    });
  });

  await page.route(/\/api\/browser-flows\/[^/]+\/runs\/[^/]+\/cancel$/, async (route: Route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    const parts = new URL(route.request().url()).pathname.split('/');
    const runId = parts[parts.length - 2];
    const run = browserFlowsSeed.runs.find((r) => r.id === runId);
    if (!run) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"run not found"}' });
      return;
    }
    run.status = 'cancelled';
    run.completed_at = '2026-07-03T14:00:00Z';
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(run) });
  });

  await page.route(/\/api\/browser-flows\/[^/]+\/run$/, async (route: Route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    const parts = new URL(route.request().url()).pathname.split('/');
    const flowId = parts[parts.length - 2];
    const flow = browserFlowsSeed.flows.find((f) => f.id === flowId);
    if (!flow) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"flow not found"}' });
      return;
    }
    const newRunId = `run-${browserFlowsSeed.runs.length + 1}`;
    browserFlowsSeed.runs.push({
      id: newRunId,
      flow_id: flowId,
      started_at: '2026-07-03T14:01:00Z',
      completed_at: null,
      status: 'running',
      input_payload: {},
      output_rows_count: 0,
      errors: [],
      proxy_used: null,
      user_agent_used: null,
      location_used: null,
    });
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ run_id: newRunId, status: 'running' }),
    });
  });

  await page.route(/\/api\/browser-flows\/[^/]+\/runs(\?.*)?$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    const parts = url.pathname.split('/');
    const flowId = parts[parts.length - 2];
    const flow = browserFlowsSeed.flows.find((f) => f.id === flowId);
    if (!flow) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"flow not found"}' });
      return;
    }
    const limit = parseInt(url.searchParams.get('limit') || '50', 10);
    const offset = parseInt(url.searchParams.get('offset') || '0', 10);
    const forFlow = browserFlowsSeed.runs
      .filter((r) => r.flow_id === flowId)
      .slice()
      .sort((a, b) => b.started_at.localeCompare(a.started_at));
    const slice = forFlow.slice(offset, offset + limit);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ runs: slice, total: forFlow.length, limit, offset }),
    });
  });

  await page.route(/\/api\/browser-flows(\?.*)?$/, async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const items = browserFlowsSeed.flows.map((f) => ({ ...f, last_run: lastRunSummary(f.id) }));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(items),
    });
  });
}

/** Seed localStorage with an Admin-role session so `/admin/*` routes mount. */
export async function seedAdminSession(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // No user_token: the session is the server's HttpOnly auth_token cookie,
    // which the app never reads (system_3 #2564). These two are display state
    // only — what the sidebar renders and what the router guard checks.
    localStorage.setItem('user_role', 'Admin');
    localStorage.setItem('user_name', 'e2e-admin');
  });
  await answerSeededProfile(page, 'e2e-admin');
}

/** A pair of `name + buffer + mimeType` chunks fed to setInputFiles; the
 *  PDF body is byte-minimal because the upload step does not parse the
 *  content (commander does, but commander is mocked). */
export const PDF_UPLOAD_PAYLOAD = [
  {
    name: 'lgh_utdrag.pdf',
    mimeType: 'application/pdf',
    buffer: GOLDEN_PDF,
  },
  {
    name: 'datavardering.pdf',
    mimeType: 'application/pdf',
    buffer: GOLDEN_PDF,
  },
];

// ---------------------------------------------------------------------------
// Card editor (system_3 #8634 / #8645). In-process mocks for /api/cardgen/*
// so the editor's specs run without aspirant-server. Seed the stores, then
// install; the GET routes answer from the stores and every other method
// falls through to whatever catch-all the spec registered before.
export type CardgenTypeSeed = { id: number; slug: string; name: string; description?: string; front_template_id: number | null; back_template_id: number | null; display_order: number };
export type CardgenTemplateSeed = { id: number; slug: string; name: string; parent_template_id: number | null; parent_slug: string; current_version_no: number; spec?: unknown };
export type CardgenAssetSeed = { id: number; sha256: string; original_filename: string; media_type: string; kind: 'image' | 'svg' | 'pdf' | 'font'; byte_size: number; pixel_width: number; pixel_height: number; uploaded_by_user_id: number; uploaded_by_name?: string; content_url: string; created_at: string };
export type CardgenExportProfileSeed = { id: number; name: string; spec: Record<string, unknown> };

export type CardgenUsageSeed = { templates: { id: number; slug: string; name: string; version_no: number; elements: string[] }[]; cards: { id: number; slug: string; name: string; version_no: number; elements: string[] }[] };

export type CardgenCardSeed = { id: number; slug: string; name: string; card_type_id: number; template_id: number | null; goal_card_id: number | null; relationship_type_id: number | null; display_order: number; current_version_no: number; data?: unknown };
export type CardgenCardVersionSeed = { version_no: number; note: string; created_by_user_id: number; created_by_name?: string; created_at: string; data: unknown };
export type CardgenResolvedElement = { name: string; props: Record<string, unknown>; provenance: Record<string, string> };
export type CardgenResolvedFace = { chain: string[]; size: { w_mm: number; h_mm: number; radius_mm: number }; size_provenance: Record<string, string>; elements: CardgenResolvedElement[] };
export type CardgenResolvedSeed = { front: CardgenResolvedFace; back: CardgenResolvedFace | null };

export const cardgenSeed: {
  types: CardgenTypeSeed[];
  templates: CardgenTemplateSeed[];
  assets: CardgenAssetSeed[];
  profiles: CardgenExportProfileSeed[];
  usage: Record<number, CardgenUsageSeed>;
  refuseNames: string[];
  cards: CardgenCardSeed[];
  resolved: Record<number, CardgenResolvedSeed>;
  templateVersions: Record<number, CardgenTemplateVersionSeed[]>;
  cardVersions: Record<number, CardgenCardVersionSeed[]>;
} = { types: [], templates: [], assets: [], profiles: [], usage: {}, refuseNames: [], cards: [], resolved: {}, templateVersions: {}, cardVersions: {} };

export function seedCardgenCards(rows: CardgenCardSeed[] = []): void { cardgenSeed.cards = rows.slice(); }
export type CardgenTemplateVersionSeed = { version_no: number; note: string; created_by_user_id: number; created_by_name?: string; created_at: string; spec: unknown };
export function seedCardgenTemplateVersions(map: Record<number, CardgenTemplateVersionSeed[]> = {}): void { cardgenSeed.templateVersions = { ...map }; }

/** The server's chain merge over the seeded specs, in test code: root to leaf,
 *  elements by name and prop, provenance = the slug that last set the prop. */
export function resolveSeedTemplate(id: number): CardgenResolvedFace {
  const chain: CardgenTemplateSeed[] = [];
  let cur = cardgenSeed.templates.find((t) => t.id === id);
  while (cur && chain.length < 16) {
    chain.unshift(cur);
    cur = cur.parent_template_id ? cardgenSeed.templates.find((t) => t.id === cur!.parent_template_id) : undefined;
  }
  const size = { w_mm: 105, h_mm: 74.25, radius_mm: 0 };
  const sizeProvenance: Record<string, string> = {};
  const elements = new Map<string, CardgenResolvedElement>();
  for (const t of chain) {
    const spec = (t.spec || {}) as { size?: Record<string, number>; elements?: Record<string, Record<string, unknown>> };
    for (const k of ['w_mm', 'h_mm', 'radius_mm'] as const) {
      if (spec.size && spec.size[k] != null) { size[k] = spec.size[k]; sizeProvenance[k] = t.slug; }
    }
    for (const [name, props] of Object.entries(spec.elements || {})) {
      const el = elements.get(name) || { name, props: {}, provenance: {} };
      for (const [k, v] of Object.entries(props || {})) { el.props[k] = v; el.provenance[k] = t.slug; }
      elements.set(name, el);
    }
  }
  const list = [...elements.values()].sort((a, b) => (Number(a.props.z) || 0) - (Number(b.props.z) || 0) || a.name.localeCompare(b.name));
  return { chain: chain.map((t) => t.slug), size, size_provenance: sizeProvenance, elements: list };
}
export function seedCardgenResolved(map: Record<number, CardgenResolvedSeed> = {}): void { cardgenSeed.resolved = { ...map }; }
export function seedCardgenCardVersions(map: Record<number, CardgenCardVersionSeed[]> = {}): void { cardgenSeed.cardVersions = { ...map }; }

/** ResolveCard in test code: the front chain (the card's override or the
 *  type's front) with the current values overlaid as "card"; the type's back
 *  without the overlay. Null when there is no front template. */
export function resolveSeedCard(card: CardgenCardSeed): CardgenResolvedSeed | null {
  const type = cardgenSeed.types.find((t) => t.id === card.card_type_id);
  const frontId = card.template_id || type?.front_template_id || null;
  if (!frontId) return null;
  const front = resolveSeedTemplate(frontId);
  const values = ((card.data as { values?: Record<string, Record<string, unknown>> } | undefined)?.values) || {};
  const byName = new Map(front.elements.map((e) => [e.name, { name: e.name, props: { ...e.props }, provenance: { ...e.provenance } }]));
  for (const [name, props] of Object.entries(values)) {
    const el = byName.get(name) || { name, props: {}, provenance: {} };
    for (const [k, v] of Object.entries(props || {})) { el.props[k] = v; el.provenance[k] = 'card'; }
    byName.set(name, el);
  }
  front.elements = [...byName.values()].sort((a, b) => (Number(a.props.z) || 0) - (Number(b.props.z) || 0) || a.name.localeCompare(b.name));
  front.chain = [...front.chain, 'card'];
  const back = type?.back_template_id ? resolveSeedTemplate(type.back_template_id) : null;
  return { front, back };
}

export function seedCardgenUsage(map: Record<number, CardgenUsageSeed> = {}): void { cardgenSeed.usage = { ...map }; }
export function seedCardgenRefusals(names: string[] = []): void { cardgenSeed.refuseNames = names.slice(); }

// Minimal bytes per kind for the content route: a 2x2 PNG, a one-rect SVG, a
// one-page PDF and a TTF header (enough for an <img>/<iframe> to load; the font
// sample names the family whether or not the browser accepts the bytes).
const CARDGEN_CONTENT: Record<CardgenAssetSeed['kind'], Buffer> = {
  // A valid 4x4 RGB PNG (four colour quadrants; the previous bytes had a bad IDAT checksum that the browser tolerated and pdfkit refused, #8652).
  image: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAIElEQVR42mO4o6EBRBpbbICIAYWjEXAHiD6c0AAiFA4ABYIV4YY8mWwAAAAASUVORK5CYII=', 'base64'),
  svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#48a"/></svg>'),
  pdf: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n160\n%%EOF\n'),
  // A real TTF (pdfmake's bundled Roboto), so FontFace and pdfmake can both parse it (#8652).
  font: Buffer.from((pdfVfs as Record<string, string>)['Roboto-Regular.ttf'], 'base64'),
};

export function seedCardgenTypes(rows: CardgenTypeSeed[] = []): void { cardgenSeed.types = rows.slice(); }
export function seedCardgenTemplates(rows: CardgenTemplateSeed[] = []): void { cardgenSeed.templates = rows.slice(); }
export function seedCardgenAssets(rows: CardgenAssetSeed[] = []): void { cardgenSeed.assets = rows.slice(); }
export function seedCardgenExportProfiles(rows: CardgenExportProfileSeed[] = []): void { cardgenSeed.profiles = rows.slice(); }

export async function installCardgenMocks(page: Page): Promise<void> {
  const json = async (route: Route, body: unknown) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  };
  const getOnly = (handler: (route: Route, url: URL) => Promise<void>) => async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await handler(route, new URL(route.request().url()));
  };
  await page.route(/\/api\/cardgen\/types(\?.*)?$/, getOnly((route) => json(route, { types: cardgenSeed.types })));
  // Templates (#8650): list and create; get and update; versions, save, restore; resolved.
  const templateResponse = (t: CardgenTemplateSeed, withSpec: boolean) => {
    const parent = cardgenSeed.templates.find((x) => x.id === t.parent_template_id);
    const { spec, ...rest } = t;
    return { ...rest, parent_slug: parent ? parent.slug : '', ...(withSpec ? { spec } : {}) };
  };
  await page.route(/\/api\/cardgen\/templates(\?.*)?$/, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      await json(route, { templates: cardgenSeed.templates.map((t) => templateResponse(t, false)) });
      return;
    }
    if (req.method() === 'POST') {
      const body = req.postDataJSON() as { slug: string; name: string; parent_template_id?: number; spec: unknown; note?: string };
      if (cardgenSeed.templates.some((t) => t.slug === body.slug)) {
        await route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":{"code":"conflict","message":"slug already exists"}}' });
        return;
      }
      const id = Math.max(0, ...cardgenSeed.templates.map((t) => t.id)) + 1;
      const t: CardgenTemplateSeed = { id, slug: body.slug, name: body.name, parent_template_id: body.parent_template_id ?? null, parent_slug: '', current_version_no: 1, spec: body.spec };
      cardgenSeed.templates.push(t);
      cardgenSeed.templateVersions[id] = [{ version_no: 1, note: body.note || '', created_by_user_id: 1, created_by_name: 'e2e-admin', created_at: '2026-10-24T20:00:00Z', spec: body.spec }];
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ template: templateResponse(t, true) }) });
      return;
    }
    await route.fallback();
  });
  await page.route(/\/api\/cardgen\/templates\/\d+$/, async (route) => {
    const req = route.request();
    const id = Number(new URL(req.url()).pathname.split('/').pop());
    const t = cardgenSeed.templates.find((x) => x.id === id);
    if (!t) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"Template not found"}}' });
      return;
    }
    if (req.method() === 'GET') {
      await json(route, { template: templateResponse(t, true) });
      return;
    }
    if (req.method() === 'PUT') {
      const body = req.postDataJSON() as { name?: string; parent_template_id?: number; clear_parent?: boolean; spec?: unknown };
      if (body.spec) {
        await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":{"code":"bad_request","message":"spec changes go through POST /cardgen/templates/:id/versions"}}' });
        return;
      }
      if (body.name) t.name = body.name;
      if (body.clear_parent) t.parent_template_id = null;
      else if (body.parent_template_id) t.parent_template_id = body.parent_template_id;
      await json(route, { template: templateResponse(t, true) });
      return;
    }
    await route.fallback();
  });
  await page.route(/\/api\/cardgen\/templates\/\d+\/versions$/, async (route) => {
    const req = route.request();
    const id = Number(new URL(req.url()).pathname.split('/')[4]);
    const t = cardgenSeed.templates.find((x) => x.id === id);
    if (!t) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    const versions = cardgenSeed.templateVersions[id] || (cardgenSeed.templateVersions[id] = [{ version_no: t.current_version_no, note: 'seed', created_by_user_id: 0, created_by_name: 'system', created_at: '2026-10-24T17:00:00Z', spec: t.spec }]);
    if (req.method() === 'GET') {
      await json(route, { versions, current_version_no: t.current_version_no });
      return;
    }
    if (req.method() === 'POST') {
      const body = req.postDataJSON() as { spec: unknown; note?: string };
      const v = { version_no: Math.max(...versions.map((x) => x.version_no)) + 1, note: body.note || '', created_by_user_id: 1, created_by_name: 'e2e-admin', created_at: '2026-10-24T20:00:00Z', spec: body.spec };
      versions.push(v);
      t.spec = body.spec;
      t.current_version_no = v.version_no;
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ version: v }) });
      return;
    }
    await route.fallback();
  });
  await page.route(/\/api\/cardgen\/templates\/\d+\/versions\/\d+\/restore$/, async (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const id = Number(parts[4]);
    const n = Number(parts[6]);
    const t = cardgenSeed.templates.find((x) => x.id === id);
    const versions = cardgenSeed.templateVersions[id] || [];
    const src = versions.find((v) => v.version_no === n);
    if (!t || !src) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    const v = { version_no: Math.max(...versions.map((x) => x.version_no)) + 1, note: `restored from v${n}`, created_by_user_id: 1, created_by_name: 'e2e-admin', created_at: '2026-10-24T20:01:00Z', spec: src.spec };
    versions.push(v);
    t.spec = src.spec;
    t.current_version_no = v.version_no;
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ version: v }) });
  });
  await page.route(/\/api\/cardgen\/templates\/\d+\/resolved$/, getOnly(async (route, url) => {
    const id = Number(url.pathname.split('/')[4]);
    const t = cardgenSeed.templates.find((x) => x.id === id);
    if (!t) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    await json(route, { template: templateResponse(t, false), resolved: resolveSeedTemplate(id) });
  }));
  // Assets (#8648): list and upload on one path; get, usage, content and
  // delete on the id paths. Uploads are parsed only as far as the filename.
  await page.route(/\/api\/cardgen\/assets(\?.*)?$/, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      const url = new URL(req.url());
      const kind = url.searchParams.get('kind');
      await json(route, { assets: cardgenSeed.assets.filter((a) => !kind || a.kind === kind) });
      return;
    }
    if (req.method() !== 'POST') {
      await route.fallback();
      return;
    }
    const body = req.postDataBuffer()?.toString('latin1') || '';
    const m = body.match(/filename="([^"]+)"/);
    const name = m ? m[1] : 'upload.bin';
    if (cardgenSeed.refuseNames.includes(name)) {
      await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 'bad_request', message: `Unsupported file type: ${name}` } }) });
      return;
    }
    const existing = cardgenSeed.assets.find((a) => a.original_filename === name);
    if (existing) {
      await json(route, { asset: existing, deduplicated: true });
      return;
    }
    const ext = (name.split('.').pop() || '').toLowerCase();
    const kind: CardgenAssetSeed['kind'] = ext === 'svg' ? 'svg' : ext === 'pdf' ? 'pdf' : ['ttf', 'otf', 'woff', 'woff2'].includes(ext) ? 'font' : 'image';
    const id = cardgenSeed.assets.reduce((m2, a) => Math.max(m2, a.id), 0) + 1;
    const asset: CardgenAssetSeed = {
      id,
      sha256: `sha-${id}`.padEnd(64, '0'),
      original_filename: name,
      media_type: kind === 'image' ? 'image/png' : kind === 'svg' ? 'image/svg+xml' : kind === 'pdf' ? 'application/pdf' : 'font/ttf',
      kind,
      byte_size: body.length,
      pixel_width: kind === 'image' ? 2 : 0,
      pixel_height: kind === 'image' ? 2 : 0,
      uploaded_by_user_id: 1,
      uploaded_by_name: 'e2e-admin',
      content_url: `/api/cardgen/assets/${id}/content`,
      created_at: '2026-10-24T18:00:00Z',
    };
    cardgenSeed.assets.push(asset);
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ asset, deduplicated: false }) });
  });
  await page.route(/\/api\/cardgen\/assets\/\d+$/, async (route) => {
    const id = Number(new URL(route.request().url()).pathname.split('/').pop());
    const idx = cardgenSeed.assets.findIndex((a) => a.id === id);
    if (idx < 0) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"Asset not found"}}' });
      return;
    }
    if (route.request().method() === 'GET') {
      await json(route, { asset: cardgenSeed.assets[idx] });
      return;
    }
    if (route.request().method() === 'DELETE') {
      const usage = cardgenSeed.usage[id];
      if (usage && (usage.templates.length || usage.cards.length)) {
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'conflict', message: 'Asset is used by a template or card; remove the reference first' }, usage }) });
        return;
      }
      cardgenSeed.assets.splice(idx, 1);
      await json(route, { status: 'success', data: { id } });
      return;
    }
    await route.fallback();
  });
  await page.route(/\/api\/cardgen\/assets\/\d+\/usage$/, getOnly(async (route, url) => {
    const id = Number(url.pathname.split('/')[4]);
    await json(route, { usage: cardgenSeed.usage[id] || { templates: [], cards: [] } });
  }));
  await page.route(/\/api\/cardgen\/assets\/\d+\/content$/, getOnly(async (route, url) => {
    const id = Number(url.pathname.split('/')[4]);
    const a = cardgenSeed.assets.find((x) => x.id === id);
    if (!a) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    const bytes = CARDGEN_CONTENT[a.kind];
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': a.media_type, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': a.kind === 'image' ? 'inline' : 'attachment' },
      body: bytes,
    });
  }));
  await page.route(/\/api\/cardgen\/export-profiles(\?.*)?$/, getOnly((route) => json(route, { profiles: cardgenSeed.profiles })));
  // Cards (#8649, #8651): list and create; get, update, delete; versions, save, restore; resolved.
  const cardResponse = (c: CardgenCardSeed, withData: boolean) => {
    const { data, ...rest } = c;
    return { ...rest, ...(withData ? { data: data || { values: {} } } : {}) };
  };
  await page.route(/\/api\/cardgen\/cards(\?.*)?$/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'GET') {
      const typeId = Number(url.searchParams.get('type_id') || 0);
      await json(route, { cards: cardgenSeed.cards.filter((c) => !typeId || c.card_type_id === typeId).map((c) => cardResponse(c, false)) });
      return;
    }
    if (req.method() === 'POST') {
      const body = req.postDataJSON() as { slug: string; name: string; card_type_id: number; template_id?: number; data: unknown; note?: string };
      if (cardgenSeed.cards.some((c) => c.slug === body.slug)) {
        await route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":{"code":"conflict","message":"slug already exists"}}' });
        return;
      }
      const id = Math.max(0, ...cardgenSeed.cards.map((c) => c.id)) + 1;
      const c: CardgenCardSeed = { id, slug: body.slug, name: body.name, card_type_id: body.card_type_id, template_id: body.template_id ?? null, goal_card_id: null, relationship_type_id: null, display_order: id, current_version_no: 1, data: body.data };
      cardgenSeed.cards.push(c);
      cardgenSeed.cardVersions[id] = [{ version_no: 1, note: body.note || '', created_by_user_id: 1, created_by_name: 'e2e-admin', created_at: '2026-10-24T20:00:00Z', data: body.data }];
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ card: cardResponse(c, true) }) });
      return;
    }
    await route.fallback();
  });
  await page.route(/\/api\/cardgen\/cards\/\d+$/, async (route) => {
    const req = route.request();
    const id = Number(new URL(req.url()).pathname.split('/').pop());
    const c = cardgenSeed.cards.find((x) => x.id === id);
    if (!c) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"Card not found"}}' });
      return;
    }
    if (req.method() === 'GET') {
      await json(route, { card: cardResponse(c, true) });
      return;
    }
    if (req.method() === 'PUT') {
      const body = req.postDataJSON() as { name?: string; template_id?: number; clear_template?: boolean; card_type_id?: number; data?: unknown };
      if (body.data) {
        await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":{"code":"bad_request","message":"data changes go through POST /cardgen/cards/:id/versions"}}' });
        return;
      }
      if (body.name) c.name = body.name;
      if (body.card_type_id) c.card_type_id = body.card_type_id;
      if (body.clear_template) c.template_id = null;
      else if (body.template_id) c.template_id = body.template_id;
      await json(route, { card: cardResponse(c, true) });
      return;
    }
    if (req.method() === 'DELETE') {
      cardgenSeed.cards = cardgenSeed.cards.filter((x) => x.id !== id);
      await json(route, { success: true, data: { id }, message: 'Card deleted' });
      return;
    }
    await route.fallback();
  });
  await page.route(/\/api\/cardgen\/cards\/\d+\/versions$/, async (route) => {
    const req = route.request();
    const id = Number(new URL(req.url()).pathname.split('/')[4]);
    const c = cardgenSeed.cards.find((x) => x.id === id);
    if (!c) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    const versions = cardgenSeed.cardVersions[id] || (cardgenSeed.cardVersions[id] = [{ version_no: c.current_version_no, note: 'seed', created_by_user_id: 0, created_by_name: 'system', created_at: '2026-10-24T17:00:00Z', data: c.data || { values: {} } }]);
    if (req.method() === 'GET') {
      await json(route, { versions, current_version_no: c.current_version_no });
      return;
    }
    if (req.method() === 'POST') {
      const body = req.postDataJSON() as { data: unknown; note?: string };
      const v = { version_no: Math.max(...versions.map((x) => x.version_no)) + 1, note: body.note || '', created_by_user_id: 1, created_by_name: 'e2e-admin', created_at: '2026-10-24T20:00:00Z', data: body.data };
      versions.push(v);
      c.data = body.data;
      c.current_version_no = v.version_no;
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ version: v }) });
      return;
    }
    await route.fallback();
  });
  await page.route(/\/api\/cardgen\/cards\/\d+\/versions\/\d+\/restore$/, async (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const id = Number(parts[4]);
    const n = Number(parts[6]);
    const c = cardgenSeed.cards.find((x) => x.id === id);
    const versions = cardgenSeed.cardVersions[id] || [];
    const src = versions.find((v) => v.version_no === n);
    if (!c || !src) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    const v = { version_no: Math.max(...versions.map((x) => x.version_no)) + 1, note: `restored from v${n}`, created_by_user_id: 1, created_by_name: 'e2e-admin', created_at: '2026-10-24T20:01:00Z', data: src.data };
    versions.push(v);
    c.data = src.data;
    c.current_version_no = v.version_no;
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ version: v }) });
  });
  await page.route(/\/api\/cardgen\/cards\/\d+\/resolved$/, getOnly(async (route, url) => {
    const id = Number(url.pathname.split('/')[4]);
    const card = cardgenSeed.cards.find((c) => c.id === id);
    if (!card) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"Card not found"}}' });
      return;
    }
    const resolved = cardgenSeed.resolved[id] || resolveSeedCard(card);
    if (!resolved) {
      await route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":{"code":"conflict","message":"Card has no front template"}}' });
      return;
    }
    await json(route, { card: cardResponse(card, false), resolved });
  }));
}
