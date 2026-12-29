<template>
  <!-- Intended user: Viktor (personal app — #4184 IA) -->
  <div class="jobs-view page">
    <ApplicationHeader title="Jobs" back-to="/member" back-label="Member" />
    <p class="page-subtitle">
      Berlin · part-time · English-speaking — deduplicated overview across the scraped boards.
    </p>

    <!-- One state for the page, in place of its body (system_3 #11025):
         a 403 from any read (the page is not this member's, no retry), a 401
         (the session ended), or a failed jobs read (the list is the page, so
         its failure is said once, not again by the about and sources lines).
         Before, each panel printed the server's own message around an empty
         shell. -->
    <ReadState
      v-if="pageState"
      :state="pageState"
      :heading="pageState === 'failed' ? 'The jobs could not be loaded' : ''"
      :message="pageState === 'failed' ? listError.reason : ''"
      data-test="jobs-page-state"
      @retry="fetchAll"
    />

    <template v-else>

    <section
      v-if="about"
      class="about-me"
      data-test="about-me"
      aria-labelledby="about-me-heading"
    >
      <h2 id="about-me-heading" class="about-me-heading">About me</h2>
      <p class="about-me-description" data-test="about-me-description">
        {{ about.description }}
      </p>
      <div class="about-me-lists">
        <div class="about-me-list" data-test="about-me-in-scope">
          <span class="about-me-list-label">Looking for</span>
          <span class="keyword-pills">
            <span
              v-for="kw in about.in_scope"
              :key="'in-' + kw"
              class="keyword-pill keyword-pill-whitelist"
            >{{ kw }}</span>
          </span>
        </div>
        <div class="about-me-list" data-test="about-me-out-of-scope">
          <span class="about-me-list-label">Not looking for</span>
          <span class="keyword-pills">
            <span
              v-for="kw in about.out_of_scope"
              :key="'out-' + kw"
              class="keyword-pill keyword-pill-blacklist"
            >{{ kw }}</span>
          </span>
        </div>
      </div>
    </section>
    <p
      v-else-if="aboutLoadError"
      class="about-me-error"
      data-test="about-me-error"
    >
      The description of what you are looking for could not be loaded. {{ aboutLoadError.reason }}
    </p>

    <details class="sources-panel" data-test="sources-panel">
      <summary class="sources-panel-summary" data-test="sources-panel-summary">
        <span>Sources &amp; criteria</span>
        <span v-if="sourcesLoadError" class="sources-status error">Sources could not be loaded. {{ sourcesLoadError.reason }}</span>
        <span v-else-if="sourcesLoading" class="sources-status muted">Laddar…</span>
        <span v-else class="sources-status muted">
          {{ sources.length }} source{{ sources.length === 1 ? '' : 's' }}
        </span>
      </summary>

      <div v-if="globalCriteria" class="sources-panel-body">
        <div class="global-criteria" data-test="sources-global-criteria">
          <div class="criteria-row">
            <span class="criteria-label">Distance ceiling</span>
            <span class="criteria-value">≤ {{ globalCriteria.max_distance_km }} km</span>
          </div>
          <div class="criteria-row">
            <span class="criteria-label">English</span>
            <span class="criteria-value">{{ globalCriteria.english_required ? 'required' : 'not required' }}</span>
          </div>
          <div class="criteria-row criteria-keywords">
            <span class="criteria-label">Keywords (whitelist)</span>
            <span class="criteria-value keyword-pills">
              <span
                v-for="kw in globalCriteria.whitelist_keywords"
                :key="'w-' + kw"
                class="keyword-pill keyword-pill-whitelist"
              >{{ kw }}</span>
            </span>
          </div>
          <div class="criteria-row criteria-keywords">
            <span class="criteria-label">Keywords (blacklist)</span>
            <span class="criteria-value keyword-pills">
              <span
                v-for="kw in globalCriteria.blacklist_keywords"
                :key="'b-' + kw"
                class="keyword-pill keyword-pill-blacklist"
              >{{ kw }}</span>
            </span>
          </div>
          <div class="criteria-row criteria-heuristic">
            <span class="criteria-label">English heuristic</span>
            <span class="criteria-value muted">{{ globalCriteria.english_heuristic }}</span>
          </div>
        </div>

        <AspDataTable
          v-if="sources.length"
          class="sources-table"
          data-test="sources-table"
          :columns="sourceColumns"
          :rows="sources"
          row-key="source"
          :row-attrs="(src) => ({ 'data-test-source': src.source })"
        >
          <template #cell-name="{ row }">
            <a
              v-if="row.board_url"
              :href="row.board_url"
              target="_blank"
              rel="noopener"
              class="src-name-link"
            >{{ row.source }}</a>
            <span v-else class="src-name-plain">{{ row.source }}</span>
          </template>
          <template #cell-desc="{ row }">
            <span v-if="row.description">{{ row.description }}</span>
            <span v-else class="muted">—</span>
          </template>
          <template #cell-proxy="{ row }">
            <span v-if="row.proxy" class="badge badge-proxy">{{ row.proxy }}</span>
            <span v-else class="muted">—</span>
          </template>
          <template #cell-run="{ row }">
            <span v-if="row.last_run_at">
              <span
                class="badge"
                :class="row.last_run_status === 'success' ? 'badge-run-ok' : 'badge-run-fail'"
              >{{ row.last_run_status || 'unknown' }}</span>
              <span class="run-time">{{ formatRelative(row.last_run_at) }}</span>
            </span>
            <span v-else class="muted">never</span>
          </template>
          <template #cell-count="{ row }">{{ row.row_count }}</template>
        </AspDataTable>
        <p v-else class="sources-empty muted" data-test="sources-empty">
          No scraper flows are registered.
        </p>
      </div>
      <div v-else-if="!sourcesLoading && !sourcesLoadError" class="sources-panel-body">
        <p class="sources-empty muted">Loading criteria…</p>
      </div>
    </details>

    <div class="tab-strip" data-test="jobs-tabs">
      <button
        type="button"
        class="tab-btn"
        :class="{ active: tab === 'all' }"
        data-test="jobs-tab-all"
        @click="setTab('all')"
      >
        All
      </button>
      <button
        type="button"
        class="tab-btn"
        :class="{ active: tab === 'saved' }"
        data-test="jobs-tab-saved"
        @click="setTab('saved')"
      >
        Saved
      </button>
    </div>

    <div class="filter-bar">
      <div class="filter-field">
        <!-- Stays `search`, which it already was: this field has no caption,
             only a placeholder, so the leading magnifier AspInput renders for
             the search type is the affordance rather than a duplicate of one.
             `data-test` rides $attrs onto the inner <input>, which is what
             jobs.spec.ts drives. -->
        <AspInput
          v-model="query"
          type="search"
          placeholder="Filter by title, company, or description…"
          data-test="jobs-filter"
          @input="onQueryInput"
        />
      </div>
      <span v-if="loading" class="filter-status">Laddar…</span>
      <span v-else-if="actionError" class="filter-status error" role="alert" data-test="jobs-action-error">{{ actionError }}</span>
      <span v-else class="filter-status muted">{{ total }} hits</span>
    </div>

    <div class="table-wrap">
      <table class="jobs-table" data-test="jobs-table">
        <thead>
          <tr>
            <th class="col-title">Title</th>
            <th class="col-source">Source</th>
            <th
              class="col-distance sortable"
              :class="{ active: sort === 'distance' }"
              data-test="sort-distance"
              @click="setSort('distance')"
            >
              Distance
            </th>
            <th
              class="col-scraped sortable"
              :class="{ active: sort === 'scraped_at' }"
              data-test="sort-scraped"
              @click="setSort('scraped_at')"
            >
              <AspTooltip content="How long ago this entry first appeared in the feed">Added</AspTooltip>
            </th>
            <th class="col-action"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!loading && !jobs.length">
            <td colspan="5" class="empty-cell" data-test="jobs-empty">
              <span v-if="listError">—</span>
              <span v-else-if="query">No jobs match “{{ query }}”.</span>
              <span v-else-if="tab === 'saved'">No saved jobs yet — press <em>Save</em> on a row to add one.</span>
              <span v-else>No jobs in the feed yet — the scrapers may not have run.</span>
            </td>
          </tr>
          <tr
            v-for="job in jobs"
            :key="job.id"
            :data-test-row-id="job.id"
          >
            <td class="col-title">
              <div class="title-cell">
                <div class="title-line">
                  <a class="title-link" :href="job.canonical_url" target="_blank" rel="noopener">{{ job.title }}</a>
                  <AspTooltip v-if="job.seen_on_sites_count > 1" :content="`Seen on ${job.seen_on_sites_count} sites`">
                    <span class="badge badge-sites">×{{ job.seen_on_sites_count }}</span>
                  </AspTooltip>
                </div>
                <div class="row-meta">
                  <!-- The Added column is hidden below 768px (see media query),
                       so surface the entry age inline for mobile — otherwise
                       the "new vs old" signal disappears on a phone. Kept on
                       the single row-meta line so it adds no vertical height
                       and row-height parity survives. -->
                  <span class="row-meta-age" data-test="job-age-mobile">
                    <span class="row-age-label">Added</span>
                    <AspTimeSince :datetime="job.scraped_at" />
                  </span>
                  <span class="row-meta-age meta-sep">·</span>
                  <template v-if="job.company || job.description_excerpt">
                    <span v-if="job.company" class="company">{{ job.company }}</span>
                    <span v-if="job.company && job.description_excerpt" class="meta-sep">·</span>
                    <span v-if="job.description_excerpt" class="excerpt">{{ job.description_excerpt }}</span>
                  </template>
                  <span v-else class="muted">—</span>
                </div>
              </div>
            </td>
            <td class="col-source">
              <span class="badge badge-source">{{ job.source }}</span>
            </td>
            <td class="col-distance">
              <span v-if="job.distance_km !== null && job.distance_km !== undefined" class="badge badge-distance">
                {{ formatDistance(job.distance_km) }}
              </span>
              <span v-else class="muted">—</span>
            </td>
            <td class="col-scraped" data-test="job-age">
              <AspTimeSince :datetime="job.scraped_at" />
            </td>
            <td class="col-action">
              <div class="action-buttons">
                <!-- Save is the affirmative row action, "Not interested" the
                     neutral one. These are per-ROW actions, so the §3.89
                     confirm->primary mapping is deliberately NOT taken
                     literally here: a solid amber button on every row of a
                     paginated table is the same §1 accent over-spend the
                     ruling itself cited when it declined the tab variant-flip.
                     Both are secondary: the render walk showed ghost dropping
                     the box entirely, which made "Not interested" read as a
                     caption under a button rather than the other half of a
                     pair. The original was two OUTLINED buttons of equal
                     weight, and two secondaries is that, at the row scale.
                     The `saved` and `btn-hide` class tokens that used to ride
                     here matched no rule in this file; the state that reads is
                     the label plus :disabled, so they are dropped rather than
                     carried onto the DS call. data-test-save / data-test-hide
                     ride $attrs onto the DS <button> — jobs.spec.ts binds
                     those, not the classes. -->
                <AspButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  :disabled="actingIds.has(job.id) || !!job.saved_at"
                  :data-test-save="job.id"
                  @click="onSave(job)"
                >
                  <span v-if="actingIds.has(job.id)">…</span>
                  <span v-else-if="job.saved_at">Saved ✓</span>
                  <span v-else>Save</span>
                </AspButton>
                <AspButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  :disabled="actingIds.has(job.id)"
                  :data-test-hide="job.id"
                  @click="onHide(job)"
                >
                  <span v-if="actingIds.has(job.id)">…</span>
                  <span v-else>Not interested</span>
                </AspButton>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="totalPages > 1" class="pagination" data-test="jobs-pagination">
      <AspButton type="button" variant="secondary" size="sm" :disabled="page <= 1 || loading" @click="changePage(page - 1)">‹ Prev</AspButton>
      <span class="page-indicator">Page {{ page }} of {{ totalPages }}</span>
      <AspButton type="button" variant="secondary" size="sm" :disabled="page >= totalPages || loading" @click="changePage(page + 1)">Next ›</AspButton>
    </div>
    </template>
  </div>
</template>

<script>
  import axios from 'axios';
  import { AspButton, AspInput, AspTimeSince, AspTooltip, AspDataTable } from '@aspirant/design-system';
  import ReadState from '../../../components/ReadState.vue';
  import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
  import { readError } from '../../../components/readError.js';

  const PER_PAGE = 25;
  const FILTER_DEBOUNCE_MS = 300;

  function formatRelative(iso) {
    if (!iso) return '';
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return iso;
    const diffMs = Date.now() - then;
    const mins = Math.round(diffMs / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.round(hours / 24);
    if (days < 30) return `${days}d ago`;
    const months = Math.round(days / 30);
    return `${months}mo ago`;
  }

  export default {
    name: 'JobsView',
    components: { ApplicationHeader, AspButton, AspInput, AspTimeSince, AspTooltip, AspDataTable, ReadState },
    data() {
      return {
        // #4278-A2: the scraper-sources panel is a uniform read → AspDataTable.
        // Rich cells (name link, proxy/run badges, muted fallbacks) render via
        // cell slots; the row's data-test-source hook rides row-attrs. Rows col
        // is right-aligned + tabular per the numeric-column convention.
        sourceColumns: [
          { key: 'name', label: 'Source', sortable: false },
          { key: 'desc', label: 'Scope', sortable: false },
          { key: 'proxy', label: 'Proxy', sortable: false },
          { key: 'run', label: 'Last run', sortable: false },
          { key: 'count', label: 'Rows', align: 'right', sortable: false },
        ],
        jobs: [],
        total: 0,
        page: 1,
        perPage: PER_PAGE,
        sort: 'distance',
        tab: 'all',
        query: '',
        loading: false,
        // null, or { kind, reason } from readError() for the jobs list read.
        listError: null,
        // A failed Save or Hide on one row, in words; the list stays.
        actionError: '',
        actingIds: new Set(),
        debounceTimer: null,
        sources: [],
        globalCriteria: null,
        sourcesLoading: false,
        sourcesLoadError: null,
        about: null,
        aboutLoadError: null,
      };
    },
    computed: {
      // Any read answered 403: the page is someone else's. Any read answered
      // 401: the session ended. The jobs read failed: nothing to show. Each
      // is said once, for the page (#11025).
      pageState() {
        const kinds = [this.listError, this.aboutLoadError, this.sourcesLoadError].map((e) => e && e.kind);
        if (kinds.includes('refused')) return 'refused';
        if (kinds.includes('signed-out')) return 'signed-out';
        if (this.listError && this.listError.kind === 'failed' && !this.loading) return 'failed';
        return '';
      },
      totalPages() {
        if (!this.total) return 1;
        return Math.max(1, Math.ceil(this.total / this.perPage));
      },
    },
    methods: {
      formatDistance(km) {
        if (km < 1) return `${Math.round(km * 1000)} m`;
        if (km < 10) return `${km.toFixed(1)} km`;
        return `${Math.round(km)} km`;
      },
      setSort(next) {
        if (this.sort === next) return;
        this.sort = next;
        this.page = 1;
        this.fetchJobs();
      },
      setTab(next) {
        if (this.tab === next) return;
        this.tab = next;
        this.page = 1;
        this.fetchJobs();
      },
      changePage(next) {
        if (next < 1 || next > this.totalPages) return;
        this.page = next;
        this.fetchJobs();
      },
      onQueryInput() {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.page = 1;
          this.fetchJobs();
        }, FILTER_DEBOUNCE_MS);
      },
      // Every read of the page, again: Try again on the page's failed state.
      fetchAll() {
        this.fetchJobs();
        this.fetchSources();
        this.fetchAbout();
      },
      async fetchJobs() {
        this.loading = true;
        this.listError = null;
        try {
          const params = {
            sort: this.sort,
            page: this.page,
            per_page: this.perPage,
          };
          if (this.query.trim()) params.q = this.query.trim();
          if (this.tab === 'saved') params.filter = 'saved';
          const resp = await axios.get('/api/jobs', { params });
          this.jobs = resp.data.jobs || [];
          this.total = resp.data.total ?? 0;
        } catch (err) {
          this.listError = readError(err);
          this.jobs = [];
          this.total = 0;
        } finally {
          this.loading = false;
        }
      },
      async onSave(job) {
        if (this.actingIds.has(job.id)) return;
        this.actionError = '';
        this.actingIds.add(job.id);
        try {
          const resp = await axios.patch(`/api/jobs/${job.id}/save`);
          const updated = resp.data;
          const idx = this.jobs.findIndex((j) => j.id === job.id);
          if (idx >= 0) {
            this.jobs.splice(idx, 1, { ...this.jobs[idx], ...updated });
          }
        } catch (err) {
          this.actionError = `That job was not saved. ${readError(err).reason}`;
        } finally {
          this.actingIds.delete(job.id);
        }
      },
      formatRelative(iso) {
        return formatRelative(iso);
      },
      async fetchAbout() {
        this.aboutLoadError = null;
        try {
          const resp = await axios.get('/api/jobs/about');
          this.about = resp.data || null;
        } catch (err) {
          this.aboutLoadError = readError(err);
          this.about = null;
        }
      },
      async fetchSources() {
        this.sourcesLoading = true;
        this.sourcesLoadError = null;
        try {
          const resp = await axios.get('/api/jobs/sources');
          this.sources = resp.data.sources || [];
          this.globalCriteria = resp.data.global_criteria || null;
        } catch (err) {
          this.sourcesLoadError = readError(err);
          this.sources = [];
          this.globalCriteria = null;
        } finally {
          this.sourcesLoading = false;
        }
      },
      async onHide(job) {
        if (this.actingIds.has(job.id)) return;
        this.actionError = '';
        this.actingIds.add(job.id);
        try {
          await axios.patch(`/api/jobs/${job.id}/hide`);
          this.jobs = this.jobs.filter((j) => j.id !== job.id);
          this.total = Math.max(0, this.total - 1);
          if (!this.jobs.length && this.page > 1) {
            this.page -= 1;
          }
          if (!this.jobs.length) {
            this.fetchJobs();
          }
        } catch (err) {
          this.actionError = `That job was not hidden. ${readError(err).reason}`;
        } finally {
          this.actingIds.delete(job.id);
        }
      },
    },
    mounted() {
      this.fetchAll();
    },
    beforeUnmount() {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
    },
  };
</script>

<style scoped>
  /* The gutter is the shell's (.page, #9501, §3.121). The 1100px cap is the
     reading width, held at the gutter, not centred (§3.114). */
  .jobs-view {
    max-width: 1100px;
    margin: 0;
  }

  .page-subtitle {
    color: var(--text-muted, #888);
    margin-bottom: var(--space-md);
  }

  .about-me {
    margin-bottom: var(--space-md);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-card, #444);
    border-left: 3px solid var(--brand-accent, #6cf);
    border-radius: var(--radius-sm, 4px);
    background-color: var(--surface-card, transparent);
    /* Pair the dark surface with its own ink; the view's inherited ink is
     * --text-on-light and --text-muted derives from currentColor since
     * design-system #27, so both collapse into --surface-card without
     * this (system_3 #3027, same class as #3014). */
    color: var(--text-on-dark);
  }

  .about-me-heading {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-muted, #888);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin: 0 0 var(--space-xs);
  }

  .about-me-description {
    margin: 0 0 var(--space-sm);
    font-size: var(--text-base);
    line-height: 1.5;
  }

  .about-me-lists {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-xs) var(--space-md);
    align-items: baseline;
  }

  .about-me-list {
    display: contents;
  }

  .about-me-list-label {
    font-size: var(--text-sm);
    color: var(--text-muted, #888);
    white-space: nowrap;
  }

  .about-me-error {
    margin: 0 0 var(--space-md);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--feedback-error-solid);
    border-radius: var(--radius-sm, 4px);
    color: var(--feedback-error-text);
    font-size: var(--text-sm);
  }

  .sources-panel {
    margin-bottom: var(--space-md);
    border: 1px solid var(--border-card, #444);
    border-radius: var(--radius-sm, 4px);
    background-color: var(--surface-card, transparent);
    /* Same surface/ink pairing as .about-me — the "Sources & criteria"
     * toggle and criteria/table text would otherwise sit at 1.99:1
     * (system_3 #3027). */
    color: var(--text-on-dark);
  }

  .sources-panel-summary {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-md);
    cursor: pointer;
    font-weight: 500;
    user-select: none;
    list-style: none;
  }

  .sources-panel-summary::before {
    content: '▸';
    font-size: var(--text-sm);
    color: var(--text-muted, #888);
    transition: transform 120ms ease;
    display: inline-block;
  }

  .sources-panel[open] > .sources-panel-summary::before {
    transform: rotate(90deg);
  }

  .sources-status {
    margin-left: auto;
    font-size: var(--text-sm);
    font-weight: 400;
  }

  .sources-status.error {
    color: var(--feedback-error-text-on-dark);
  }

  .sources-status.muted {
    color: var(--text-muted, #888);
  }

  .sources-panel-body {
    padding: var(--space-sm) var(--space-md) var(--space-md);
    border-top: 1px solid var(--border-card, #333);
  }

  .global-criteria {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-xs) var(--space-md);
    align-items: baseline;
    margin-bottom: var(--space-md);
    padding-bottom: var(--space-sm);
    border-bottom: 1px dashed var(--border-card, #333);
  }

  .criteria-row {
    display: contents;
  }

  .criteria-label {
    font-size: var(--text-sm);
    color: var(--text-muted, #888);
    white-space: nowrap;
  }

  .criteria-value {
    font-size: var(--text-sm);
  }

  .criteria-value.muted {
    color: var(--text-muted, #888);
    font-style: italic;
  }

  .keyword-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .keyword-pill {
    display: inline-block;
    padding: 2px 6px;
    font-size: var(--text-xs, 11px);
    border-radius: var(--radius-sm, 4px);
    font-family: var(--font-mono, monospace);
    background-color: var(--surface-input, rgba(255,255,255,0.05));
  }

  .keyword-pill-whitelist {
    border: 1px solid rgba(102, 204, 102, 0.5);
    color: inherit;
  }

  .keyword-pill-blacklist {
    border: 1px solid rgba(204, 102, 102, 0.5);
    color: inherit;
  }

  /* AspDataTable (#4278-A2) owns the table/header/cell treatment now. Only the
     cell CONTENT styles survive; the numeric Rows column is right-aligned via
     the column's `align: 'right'` (→ .data-table__td--right), and tabular
     figures are restored on that cell with :deep since a scoped class cannot
     reach the DS-rendered <td>. */
  .sources-table :deep(.data-table__td--right) {
    font-variant-numeric: tabular-nums;
  }

  .sources-table .src-name-link,
  .sources-table .src-name-plain {
    white-space: nowrap;
  }

  .sources-table .src-name-link {
    color: inherit;
    text-decoration: underline dotted;
  }

  .badge-proxy {
    display: inline-block;
    padding: 1px 6px;
    border-radius: var(--radius-sm, 4px);
    font-size: var(--text-xs, 11px);
    background-color: var(--surface-input, rgba(255,255,255,0.05));
    border: 1px solid var(--border-card, #444);
  }

  .badge-run-ok {
    display: inline-block;
    padding: 1px 6px;
    border-radius: var(--radius-sm, 4px);
    font-size: var(--text-xs, 11px);
    background-color: rgba(102, 204, 102, 0.15);
    color: inherit;
    border: 1px solid rgba(102, 204, 102, 0.5);
  }

  .badge-run-fail {
    display: inline-block;
    padding: 1px 6px;
    border-radius: var(--radius-sm, 4px);
    font-size: var(--text-xs, 11px);
    background-color: rgba(204, 102, 102, 0.15);
    color: inherit;
    border: 1px solid rgba(204, 102, 102, 0.5);
  }

  .run-time {
    margin-left: var(--space-xs, 4px);
    color: var(--text-muted, #888);
  }

  .sources-empty {
    margin: 0;
    padding: var(--space-sm) 0;
  }

  .tab-strip {
    display: flex;
    gap: var(--space-xs);
    margin-bottom: var(--space-md);
    border-bottom: 1px solid var(--border-card, #333);
  }

  .tab-btn {
    padding: var(--space-xs) var(--space-md);
    background-color: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    color: var(--text-muted, #888);
    font-size: var(--text-base);
    cursor: pointer;
    margin-bottom: -1px;
  }

  .tab-btn:hover {
    color: inherit;
  }

  .tab-btn.active {
    color: inherit;
    border-bottom-color: var(--brand-accent, #6cf);
  }

  .filter-bar {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    margin-bottom: var(--space-md);
  }

  /* Only the flex share is ours now; the border, fill, radius and ink are
     AspInput's. A class ON the component would land on the inner <input>
     (inheritAttrs is false there), which this file's data-v scope attribute
     does not reach — hence a wrapper. */
  .filter-field {
    flex: 1;
  }

  .filter-status {
    font-size: var(--text-sm);
    white-space: nowrap;
  }

  .filter-status.error {
    color: var(--feedback-error-text);
  }

  .filter-status.muted {
    color: var(--text-muted, #888);
  }

  .table-wrap {
    overflow-x: auto;
    border: 1px solid var(--border-card, #444);
    border-radius: var(--radius-sm, 4px);
  }

  .jobs-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--text-sm);
    table-layout: fixed;
  }

  .jobs-table th,
  .jobs-table td {
    text-align: left;
    padding: var(--space-sm);
    border-bottom: 1px solid var(--border-card, #333);
    vertical-align: middle;
    overflow: hidden;
  }

  .jobs-table tbody tr {
    height: 80px;
  }

  .jobs-table th {
    font-weight: 600;
    background-color: var(--surface-card, transparent);
    /* The sticky header paints --surface-card over the scrolling body, so
     * it must carry its own ink; body cells keep the view's inherited ink
     * on the page background (system_3 #3027). */
    color: var(--text-on-dark);
    position: sticky;
    top: 0;
  }

  .col-title { width: 52%; }
  .col-source { width: 12%; }
  .col-distance { width: 10%; }
  .col-scraped { width: 10%; }
  .col-action { width: 16%; }

  .jobs-table th.sortable {
    cursor: pointer;
    user-select: none;
  }

  .jobs-table th.sortable:hover {
    color: var(--brand-accent, #6cf);
  }

  .jobs-table th.sortable.active {
    color: var(--brand-accent, #6cf);
  }

  .title-cell {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: var(--space-2xs);
    height: 100%;
    min-width: 0;
    overflow: hidden;
  }

  .title-line {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    min-width: 0;
  }

  .title-link {
    font-weight: 600;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    text-overflow: ellipsis;
    word-break: break-word;
    line-height: 1.3;
    max-height: 2.6em;
    min-width: 0;
    flex: 1 1 auto;
  }

  .row-meta {
    font-size: var(--text-xs);
    color: var(--text-muted, #888);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .meta-sep {
    margin: 0 var(--space-2xs);
  }

  /* Desktop shows the age in its own "Added" column; the inline row-meta age
     is a mobile-only fallback for when that column is hidden. Inline (not a
     new line) so it adds no row height and equal-height parity survives. */
  .row-meta-age {
    display: none;
  }

  .row-age-label {
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-right: var(--space-2xs, 4px);
  }

  .col-source,
  .col-scraped {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: var(--radius-pill, 999px);
    font-size: var(--text-xs);
    font-weight: 500;
    line-height: 1.4;
    white-space: nowrap;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .badge-distance {
    background-color: var(--badge-distance-bg, #1f3a5f);
    color: var(--badge-distance-fg, #cfe0ff);
  }

  .badge-source {
    background-color: var(--badge-source-bg, #1f5f3a);
    color: var(--badge-source-fg, #cfffd0);
  }

  .badge-sites {
    background-color: var(--badge-sites-bg, #3a1f5f);
    color: var(--badge-sites-fg, #e0cfff);
    flex: 0 0 auto;
  }

  .action-buttons {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    align-items: stretch;
  }

  /* The row actions are AspButtons now (both secondary, size="sm" for the row — see the template comment on why the
     confirm->primary mapping is not taken literally at row scale). DS owns
     fill, border, hover and the disabled state; .action-buttons above still
     stacks them. */

  .empty-cell {
    text-align: center;
    padding: var(--space-xl);
    color: var(--text-muted, #888);
  }

  .muted {
    color: var(--text-muted, #888);
  }

  .pagination {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-md);
    margin-top: var(--space-md);
  }

  /* No `.pagination button` rule here any more, and it must not come back: a
     wrapper-descendant selector (0,1,1) still matches the <button> AspButton
     renders and outranks .btn--secondary (0,1,0) on background-color and
     border, so it would silently repaint the DS pager. The strip's own layout
     lives in .pagination above; the buttons are secondary/sm (§3.89 Q3). */

  .page-indicator {
    font-size: var(--text-sm);
    color: var(--text-muted, #888);
  }

  @media (max-width: 767px) {
    .filter-bar {
      flex-direction: column;
      align-items: stretch;
    }

    .col-source,
    .col-scraped {
      display: none;
    }

    .row-meta-age {
      display: inline;
    }

    .col-title { width: 60%; }
    .col-distance { width: 14%; }
    .col-action { width: 26%; }
  }
</style>
