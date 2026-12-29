<template>
  <!-- Intended user: father (personal app — #4184 IA) -->
  <div class="pappas-view page">
    <ApplicationHeader title="Pappas pushups" back-to="/member" back-label="Member" />
    <p class="page-subtitle">
      60 dagars utmaning — 1000 armhävningar mellan 1 juli och 29 augusti 2026.
    </p>

    <!-- The player is for the challenge's owner. A refused or signed-out
         visitor sees the title and the refusal, nothing else (system_3
         #12886, UX walk AM-2). It waits for the first answer, so a refused
         visitor never sees it drawn and then taken away; an outage keeps it. -->
    <div v-if="showPlayer" class="music-row" data-test="pushups-player">
      <RobbansTusen></RobbansTusen>
    </div>

    <ReadState
      v-if="loading || loadError"
      :state="loading ? 'loading' : loadError.kind"
      :heading="stateWords.heading"
      :message="stateWords.message"
      sign-in-label="Logga in"
      loading-label="Laddar"
      retry-label="Försök igen"
      skeleton="row"
      :rows="6"
      :columns="3"
      @retry="fetchAll"
    />

    <template v-else>
      <transition name="toast">
        <div v-if="activeToast" class="milestone-toast">{{ activeToast }}</div>
      </transition>

      <div class="chart-card">
        <h3>Pushups</h3>
        <div class="chart-wrap">
          <canvas ref="chartCanvas"></canvas>
        </div>
        <div class="chart-meta">
          <span>{{ cumulativeTotal }} av {{ target }} armhävningar</span>
          <span v-if="daysWithData > 0" class="chart-meta-sep">·</span>
          <span v-if="daysWithData > 0">
            Snitt så långt: {{ averagePerLoggedDay }} per loggad dag
          </span>
        </div>
      </div>

      <div class="entries-card">
        <h3>Dagar</h3>
        <details
          v-for="week in weekChunks"
          :key="week.index"
          class="week-block"
          :open="week.containsToday"
        >
          <summary class="week-summary">
            <span class="week-label">Vecka {{ week.index + 1 }}</span>
            <span class="week-range">{{ week.label }}</span>
            <span v-if="week.containsToday" class="week-today-pill">idag</span>
          </summary>
          <table class="entries-table">
            <thead>
              <tr>
                <th>Datum</th>
                <th>Antal</th>
                <th>Total</th>
                <th>Meddelande</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in week.rows"
                :key="row.date"
                :class="{ locked: !row.editable, today: row.isToday }"
              >
                <td class="date-cell">
                  <span class="weekday">{{ row.weekday }}</span>
                  <span class="date-label">{{ row.dateLabel }}</span>
                </td>
                <td class="count-cell">
                  <!-- @change still receives the native event: AspInput binds
                       $attrs onto the inner <input>, so `event.target` is the
                       real control and onCountChange's write-back on invalid
                       input (`event.target.value = row.count`) still lands. -->
                  <div class="count-field">
                    <AspInput
                      type="number"
                      min="0"
                      step="1"
                      :model-value="row.count ?? ''"
                      :disabled="!row.editable || savingDates.has(row.date)"
                      @change="onCountChange(row, $event)"
                      :aria-label="`Antal armhävningar för ${row.dateLabel}`"
                    />
                  </div>
                  <span v-if="savingDates.has(row.date)" class="saving-pill">sparar…</span>
                  <span v-else-if="errorDates.has(row.date)" class="error-pill">fel</span>
                </td>
                <td class="cumulative-cell">{{ row.cumulative !== null ? row.cumulative : '—' }}</td>
                <td class="message-cell">
                  <span v-if="row.message" class="milestone-badge">{{ row.message }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </details>
      </div>
    </template>
  </div>
</template>

<script>
  import { AspInput } from '@aspirant/design-system';
  import axios from 'axios';
  import { markRaw } from 'vue';
  import ReadState from '../../../components/ReadState.vue';
  import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
  import { readError, READ_ERROR_WORDS_SV, REFUSAL_WORDS_SV } from '../../../components/readError.js';

  // The state's words, in Swedish like every other word on the page (#5303;
  // design_agent c68306 on system_3 #11025).
  const SV_STATE_WORDS = {
    refused: REFUSAL_WORDS_SV,
    'signed-out': { heading: 'Din session har gått ut', message: 'Logga in igen.' },
  };
  import {
    Chart,
    LineController,
    LineElement,
    PointElement,
    LinearScale,
    CategoryScale,
    Tooltip,
    Legend,
    Filler,
  } from 'chart.js';
  import RobbansTusen from '../../../components/RobbansTusen.vue';
  import { seriesColor, tokenColor } from '../../../composables/chartSeries.js';

  Chart.register(
    LineController,
    LineElement,
    PointElement,
    LinearScale,
    CategoryScale,
    Tooltip,
    Legend,
    Filler
  );

  const TARGET = 1000;
  // Roof raised to 3000 (operator #2848); the earlier #2759 change took it to
  // 2000. Two reference markings live inside this range: a line at 2000 and a
  // line at the 3000 roof. Colours are the DS CVD-safe series palette, resolved
  // at render time against the chart's surface (see renderChart / chartSeries.js).
  const CHART_CEILING = 3000;
  const LINE_2000 = 2000;
  const LINE_3000 = 3000;
  const EDIT_WINDOW_DAYS = 2;

  // Crowns: one for passing the 1000 goal, then one more per 100 from 1500 up
  // (operator #2661). 1499 -> 👑, 1500 -> 👑👑, 1600 -> 👑👑👑, … 2000 -> 👑×7.
  const CROWN_STEP_START = 1500;
  const CROWN_STEP = 100;

  function crownCount(running) {
    if (running <= TARGET) return 0;
    let crowns = 1;
    if (running >= CROWN_STEP_START) {
      crowns += Math.floor((running - CROWN_STEP_START) / CROWN_STEP) + 1;
    }
    return crowns;
  }

  const SV_WEEKDAYS = ['sön', 'mån', 'tis', 'ons', 'tor', 'fre', 'lör'];
  const SV_MONTHS = [
    'jan', 'feb', 'mar', 'apr', 'maj', 'jun',
    'jul', 'aug', 'sep', 'okt', 'nov', 'dec',
  ];

  function parseISODate(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  const STOCKHOLM_TODAY_FMT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Stockholm',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  function todayInStockholm() {
    return parseISODate(STOCKHOLM_TODAY_FMT.format(new Date()));
  }

  function dayDiff(a, b) {
    const ms = a.getTime() - b.getTime();
    return Math.round(ms / 86400000);
  }

  function chunkIntoWeeks(rows) {
    const chunks = [];
    for (let i = 0; i < rows.length; i += 7) {
      const slice = rows.slice(i, i + 7);
      const first = slice[0];
      const last = slice[slice.length - 1];
      chunks.push({
        index: chunks.length,
        label: `${first.dateLabel} – ${last.dateLabel}`,
        rows: slice,
        containsToday: slice.some((r) => r.isToday),
      });
    }
    return chunks;
  }

  export default {
    name: 'PappasPushups',
    components: { ApplicationHeader, AspInput, RobbansTusen, ReadState },
    data() {
      return {
        target: TARGET,
        entries: [],
        milestones: [],
        loading: true,
        answered: false,
        // null, or { kind: 'refused' | 'failed', reason } from readError().
        loadError: null,
        savingDates: new Set(),
        errorDates: new Set(),
        activeToast: null,
        toastTimer: null,
        chart: null,
      };
    },
    computed: {
      showPlayer() {
        // `answered`, not `!loading`: a retry after an outage must not take
        // the player away mid-song.
        return this.answered && (!this.loadError || this.loadError.kind === 'failed');
      },
      stateWords() {
        const kind = this.loadError && this.loadError.kind;
        return SV_STATE_WORDS[kind] || { heading: 'Utmaningen kunde inte laddas', message: this.loadError ? this.loadError.reason : '' };
      },
      milestoneMap() {
        const map = new Map();
        for (const m of this.milestones) {
          map.set(m.cumulative_count, m.message_sv);
        }
        return map;
      },
      tableRows() {
        const today = todayInStockholm();
        let running = 0;
        const rows = [];
        for (const entry of this.entries) {
          const date = parseISODate(entry.date);
          const diff = dayDiff(date, today);
          const editable = Math.abs(diff) <= EDIT_WINDOW_DAYS;
          const count = entry.count;
          let cumulative = null;
          let message = null;
          const isPastOrToday = diff <= 0;
          if (count === null || count === undefined) {
            if (isPastOrToday) message = 'vilodag?';
          } else if (count === 0) {
            cumulative = running;
            message = 'vilodag?';
          } else {
            running += count;
            cumulative = running;
            if (running > TARGET) {
              message = '👑'.repeat(crownCount(running));
            } else if (this.milestoneMap.has(running)) {
              message = this.milestoneMap.get(running);
            }
          }
          rows.push({
            date: entry.date,
            count,
            cumulative,
            editable,
            isToday: diff === 0,
            weekday: SV_WEEKDAYS[date.getUTCDay()],
            dateLabel: `${date.getUTCDate()} ${SV_MONTHS[date.getUTCMonth()]}`,
            message,
          });
        }
        return rows;
      },
      weekChunks() {
        return chunkIntoWeeks(this.tableRows);
      },
      cumulativeTotal() {
        let total = 0;
        for (const e of this.entries) {
          if (e.count !== null && e.count !== undefined) total += e.count;
        }
        return total;
      },
      daysWithData() {
        return this.entries.filter((e) => e.count !== null && e.count !== undefined).length;
      },
      averagePerLoggedDay() {
        if (!this.daysWithData) return 0;
        return Math.round(this.cumulativeTotal / this.daysWithData);
      },
    },
    methods: {
      async fetchAll() {
        this.loading = true;
        this.loadError = null;
        try {
          const [entriesResp, milestonesResp] = await Promise.all([
            axios.get('/api/pushups/entries'),
            axios.get('/api/pushups/milestones'),
          ]);
          this.entries = entriesResp.data.entries || [];
          this.milestones = milestonesResp.data.milestones || [];
        } catch (err) {
          // The transport detail goes to the console; the page says it in
          // Swedish, like every other word on it (#5303).
          console.error('Pushups: kunde inte hämta data', err);
          // A 403 is a refusal, not an outage: it gets the refusal, with no
          // retry, instead of "we could not reach the server" (#11025).
          this.loadError = readError(err, READ_ERROR_WORDS_SV);
        }
        this.loading = false;
        this.answered = true;
        this.$nextTick(() => this.renderChart());
      },
      async onCountChange(row, event) {
        const raw = event.target.value;
        const parsed = raw === '' ? null : Number(raw);
        if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) {
          event.target.value = row.count ?? '';
          return;
        }

        this.errorDates.delete(row.date);
        this.savingDates.add(row.date);

        const prevCumulative = this.cumulativeTotal;
        try {
          const resp = await axios.patch(`/api/pushups/entries/${row.date}`, { count: parsed });
          const updated = resp.data.entry;
          const idx = this.entries.findIndex((e) => e.date === row.date);
          if (idx !== -1) {
            this.entries[idx] = { ...this.entries[idx], count: updated.count };
          }
          this.$nextTick(() => {
            this.renderChart();
            this.maybeFireMilestoneToast(prevCumulative);
          });
        } catch (err) {
          this.errorDates.add(row.date);
          event.target.value = row.count ?? '';
          // A per-row save failure is a toast, not a read state — the page is
          // fine and one cell did not save. Keep the SERVER's message when it
          // sent one (that is product prose from the API) and drop the axios
          // fallback, which is the only part that leaked (#5303).
          const msg = err.response?.data?.error?.message;
          this.flashToast(msg ? `Kunde inte spara: ${msg}` : 'Kunde inte spara. Försök igen.');
        } finally {
          this.savingDates.delete(row.date);
        }
      },
      maybeFireMilestoneToast(prevCumulative) {
        const current = this.cumulativeTotal;
        if (current <= prevCumulative) return;
        let highest = null;
        for (const m of this.milestones) {
          if (m.cumulative_count > prevCumulative && m.cumulative_count <= current) {
            if (!highest || m.cumulative_count > highest.cumulative_count) highest = m;
          }
        }
        if (highest) this.flashToast(highest.message_sv);
      },
      flashToast(message) {
        this.activeToast = message;
        if (this.toastTimer) clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(() => {
          this.activeToast = null;
        }, 4500);
      },
      renderChart() {
        const canvas = this.$refs.chartCanvas;
        if (!canvas) return;

        const labels = this.entries.map((e) => {
          const d = parseISODate(e.date);
          return `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
        });
        let running = 0;
        const cumulative = this.entries.map((e) => {
          if (e.count !== null && e.count !== undefined) running += e.count;
          return running;
        });
        const targetLine = labels.map(() => this.target);
        const line2000 = labels.map(() => LINE_2000);
        const line3000 = labels.map(() => LINE_3000);

        if (this.chart) {
          this.chart.data.labels = labels;
          this.chart.data.datasets[0].data = cumulative;
          this.chart.data.datasets[1].data = targetLine;
          this.chart.data.datasets[2].data = line2000;
          this.chart.data.datasets[3].data = line3000;
          this.chart.update();
          return;
        }

        // markRaw: Options-API data() would wrap the Chart.js instance in a deep
        // reactive Proxy, and the post-save chart.update() then stalls WebKit's
        // main thread -- the page stopped responding after every save under
        // mobile-safari (system_3 #7996). Chart.js state must never be reactive.
        this.chart = markRaw(new Chart(canvas, {
          type: 'line',
          data: {
            labels,
            datasets: [
              {
                label: 'Kumulativ',
                data: cumulative,
                borderColor: seriesColor(canvas, 1),
                backgroundColor: seriesColor(canvas, 1, { alpha: 0.15 }),
                fill: true,
                tension: 0.15,
                pointRadius: 2,
              },
              {
                label: `Mål (${this.target})`,
                data: targetLine,
                borderColor: seriesColor(canvas, 10),
                borderDash: [6, 4],
                pointRadius: 0,
                fill: false,
              },
              {
                label: '2000',
                data: line2000,
                borderColor: seriesColor(canvas, 5),
                borderDash: [6, 4],
                pointRadius: 0,
                fill: false,
              },
              {
                label: 'Tak (3000)',
                data: line3000,
                borderColor: seriesColor(canvas, 4),
                borderDash: [6, 4],
                pointRadius: 0,
                fill: false,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              y: { beginAtZero: true, suggestedMax: CHART_CEILING, max: CHART_CEILING },
            },
            plugins: {
              legend: {
                position: 'bottom',
                labels: { color: tokenColor('--text-on-dark', '#e4e4e4') },
              },
              tooltip: { mode: 'index', intersect: false },
            },
          },
        }));
      },
    },
    mounted() {
      this.fetchAll();
    },
    beforeUnmount() {
      if (this.chart) this.chart.destroy();
      if (this.toastTimer) clearTimeout(this.toastTimer);
    },
  };
</script>

<style scoped>
/* The gutter is the shell's (.page, #9501, §3.121): no padding, no 100vh, no
   centring. The 900px cap is the reading width, held at the gutter (§3.114). */
.pappas-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 900px;
  margin: 0;
  color: var(--text-on-light);
}

.page-subtitle {
  color: var(--text-muted);
  font-weight: normal;
  margin-bottom: var(--space-xs);
}

.music-row {
  margin: var(--space-md) 0 var(--space-xl) 0;
  display: flex;
}

.loading-text,
.error-text {
  font-size: var(--text-lg);
  padding: var(--space-xl) 0;
}

.error-text {
  color: var(--feedback-error);
}

.milestone-toast {
  position: fixed;
  top: var(--space-xl);
  left: 50%;
  transform: translateX(-50%);
  background-color: var(--brand-primary);
  color: #1a1a1a;
  padding: var(--space-sm) var(--space-lg);
  border-radius: var(--radius-lg);
  font-weight: 600;
  z-index: 100;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.3s ease, transform 0.3s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, -20px);
}

.chart-card,
.entries-card {
  background-color: var(--surface-card);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-lg);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.chart-card h3,
.entries-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-lg);
  margin: 0 0 var(--space-md) 0;
}

.chart-wrap {
  height: 560px;
  position: relative;
}

.chart-meta {
  color: var(--text-muted);
  font-size: var(--text-sm);
  margin-top: var(--space-sm);
  display: flex;
  gap: var(--space-xs);
  align-items: center;
  flex-wrap: wrap;
}

.chart-meta-sep {
  opacity: 0.5;
}

.week-block {
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.week-block:first-of-type {
  border-top: none;
}

.week-summary {
  cursor: pointer;
  padding: var(--space-sm) var(--space-xs);
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  list-style: none;
  user-select: none;
  color: var(--text-on-dark);
}

.week-summary::-webkit-details-marker {
  display: none;
}

.week-summary::before {
  content: '▸';
  display: inline-block;
  width: 1em;
  color: var(--text-muted);
  transition: transform var(--transition-fast);
}

.week-block[open] > .week-summary::before {
  transform: rotate(90deg);
}

.week-label {
  font-weight: 600;
  color: var(--text-heading-card);
}

.week-range {
  color: var(--text-muted);
  font-size: var(--text-sm);
}

.week-today-pill {
  margin-left: auto;
  padding: 0 var(--space-xs);
  font-size: var(--text-xs);
  background-color: var(--brand-primary);
  color: #1a1a1a;
  border-radius: var(--radius-sm);
  font-weight: 600;
}

.entries-table {
  width: 100%;
  border-collapse: collapse;
}

.entries-table th,
.entries-table td {
  padding: var(--space-xs) var(--space-sm);
  text-align: left;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.entries-table th {
  font-weight: 600;
  font-size: var(--text-sm);
  color: var(--text-muted);
}

.entries-table tr.locked td {
  opacity: 0.5;
}

.entries-table tr.locked td.count-cell,
.entries-table tr.locked td.cumulative-cell {
  opacity: 1;
}

.entries-table tr.today {
  background-color: rgba(255, 179, 0, 0.06);
}

.date-cell {
  white-space: nowrap;
}

.date-cell .weekday {
  display: inline-block;
  width: 2.5em;
  color: var(--text-muted);
  text-transform: lowercase;
}

/* Width, flow and the numeric alignment stay ours; the fill, border, ink,
   focus ring and disabled treatment are the component's now. The three rules
   this replaces existed to hand-build what AspInput already ships — including
   the `-webkit-text-fill-color: #fff` override on a locked row, which was there
   only because a browser greys out a disabled <input>'s text and the old
   translucent fill left nothing behind it. `inline-block`, because AspInput's
   root is a block-level flex column and the saving/error pill is its sibling
   inside the same cell. */
.count-field {
  display: inline-block;
  /* 5em, but 5em of WHAT: the old rule sat on the <input>, which set its own
     --text-base font-size, so the em resolved against that. On the wrapper the
     em would resolve against the cell's smaller font and the field would come
     out at 54px instead of 80px. Restating the font-size here keeps the column
     width identical across the swap. */
  font-size: var(--text-base);
  width: 5em;
  vertical-align: middle;
}

.count-field :deep(.field__input) {
  text-align: right;
  font-weight: 700;
  font-size: var(--text-base);
}

.saving-pill,
.error-pill {
  margin-left: var(--space-xs);
  font-size: var(--text-xs);
  padding: 0 var(--space-xs);
  border-radius: var(--radius-sm);
}

.saving-pill {
  color: var(--text-muted);
}

.error-pill {
  color: var(--feedback-error);
  border: 1px solid currentColor;
}

.cumulative-cell {
  font-variant-numeric: tabular-nums;
  color: #ffffff;
  font-weight: 700;
}

.milestone-badge {
  display: inline-block;
  padding: 2px 8px;
  background-color: var(--brand-primary);
  color: #1a1a1a;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  font-weight: 600;
}

@media (max-width: 600px) {
  .entries-table th:nth-child(3),
  .entries-table td:nth-child(3) {
    display: none;
  }
  .chart-wrap {
    height: 440px;
  }
}
</style>
