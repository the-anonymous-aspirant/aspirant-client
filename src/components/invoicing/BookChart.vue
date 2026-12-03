<template>
  <figure
    class="book-chart"
    data-test="book-chart"
    :data-labels="labels.join(',')"
    :data-income="incomeEuros.join(',')"
    :data-expenses="expenseEuros.join(',')"
    :data-income-color="seriesColors.income"
    :data-expense-color="seriesColors.expense"
  >
    <figcaption><h3>In and out per month</h3></figcaption>
    <p v-if="!labels.length" class="muted" data-test="book-chart-empty">Nothing in the book yet.</p>
    <template v-else>
      <AspChart
        type="bar"
        :data="chartData"
        :options="options"
        :height="180"
        :plugins="[axisProbe, barProbe]"
        aria-label="In and out per month in euros"
      />
      <p class="stat__range muted" data-test="book-chart-range">{{ caption }}</p>
    </template>
  </figure>
</template>

<script>
  import { AspChart } from '@aspirant/design-system';
  import { MONTHS_SHORT as MONTHS, berlinMonthKey, formatMoney } from './api.js';
  import { axisProbe, barProbe, monthAxis, moneyTick } from './chartAxis.js';

  const Y_AXIS_WIDTH = 56;
  // The height in pixels of the mark a month at zero draws (#12888).
  const ZERO_MARK_PX = 2;

  const monthOf = (d) => {
    const m = String(d || '').slice(0, 7);
    return /^\d{4}-\d{2}$/.test(m) ? m : null;
  };

  const resolveToken = (name, fallback) => {
    if (typeof document === 'undefined') return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  };

  // The Book tab's monthly bar chart (system_3 #10414-D), on the same month
  // axis as InvoicesChart.vue's own charts — same zero-fill-to-today walk, same
  // y-axis width and money tick format, so a month lines up the same way and
  // reads the same whether ze is looking at Invoices or Book. Two series on
  // one chart (unlike InvoicesChart's three single-series charts), so the
  // legend is ON here, not hidden.
  //
  // Colours (design_agent c63777/c63825, operator c63803: "let's go with
  // black"): income in the book's own ink, expenses in its red, explicit on
  // each dataset rather than AspChart's default series palette, resolved live
  // off the root element so a theme flip (the live OS-preference watcher,
  // #4245) repaints the bars without a reload.
  export default {
    name: 'BookChart',
    components: { AspChart },
    props: {
      payments: { type: Array, required: true },
      expenses: { type: Array, required: true },
      // Injected in tests; defaults to the browser clock.
      now: { type: Date, default: null },
    },
    data() {
      return { themeTick: 0, axisProbe, barProbe };
    },
    computed: {
      income() {
        return this.payments.filter((p) => p.kind === 'incoming');
      },
      incomeMonths() {
        return this.income.map((p) => monthOf(p.paid_on));
      },
      expenseMonths() {
        return this.expenses.map((e) => monthOf(e.paid_on));
      },
      // Today's month in Berlin (system_3 #12269), the same shape as every
      // other month in `months`.
      currentKey() {
        return berlinMonthKey(this.now || new Date());
      },
      months() {
        const seen = [...this.incomeMonths, ...this.expenseMonths].filter(Boolean);
        if (!seen.length) return [];
        const last = this.currentKey;
        let [y, m] = seen.reduce((a, b) => (a < b ? a : b)).split('-').map(Number);
        const end = seen.reduce((a, b) => (a > b ? a : b), last);
        const out = [];
        for (let guard = 0; guard < 240; guard++) {
          const key = `${y}-${String(m).padStart(2, '0')}`;
          out.push(key);
          if (key >= end) break;
          m += 1;
          if (m > 12) {
            m = 1;
            y += 1;
          }
        }
        return out;
      },
      labels() {
        return this.months.map((k) => `${MONTHS[Number(k.slice(5)) - 1]} ${k.slice(0, 4)}`);
      },
      incomeEuros() {
        return this.months.map(
          (k) => this.income.reduce((s, p, n) => (this.incomeMonths[n] === k ? s + (Number(p.gross_cents) || 0) : s), 0) / 100
        );
      },
      expenseEuros() {
        return this.months.map(
          (k) => this.expenses.reduce((s, e, n) => (this.expenseMonths[n] === k ? s + (Number(e.amount_cents) || 0) : s), 0) / 100
        );
      },
      // A sentence, with the current month "so far" (system_3 #12282, the
      // review's point 2), in the chart's In and Out (#12288, c76515).
      caption() {
        const i = this.months.indexOf(this.currentKey);
        const head = 'In and out by the month the money moved.';
        if (i < 0) return head;
        const money = (v) => formatMoney(Math.round(v * 100));
        return `${head} ${MONTHS[Number(this.currentKey.slice(5)) - 1]} so far: In ${money(this.incomeEuros[i])}, Out ${money(this.expenseEuros[i])}.`;
      },
      seriesColors() {
        // eslint-disable-next-line no-unused-expressions
        this.themeTick; // tracked so a theme flip recomputes these
        return {
          income: resolveToken('--text-body', '#424242'),
          expense: resolveToken('--feedback-error-text', '#8b0f10'),
        };
      },
      // A month at zero still draws a mark (system_3 #12888, §3.79): a bar
      // at €0 has no height in Chart.js, so an all-zero Out read the same
      // as a series that never loaded. `minBarLength` gives each zero bar a
      // short mark on the baseline in its series' hue.
      chartData() {
        const c = this.seriesColors;
        return {
          labels: this.labels,
          datasets: [
            { label: 'In', data: this.incomeEuros, backgroundColor: c.income, borderColor: c.income, minBarLength: ZERO_MARK_PX },
            { label: 'Out', data: this.expenseEuros, backgroundColor: c.expense, borderColor: c.expense, minBarLength: ZERO_MARK_PX },
          ],
        };
      },
      options() {
        return {
          layout: { autoPadding: false, padding: { top: 6, right: 6, bottom: 0, left: 0 } },
          plugins: {
            legend: { display: true },
            tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatMoney(Math.round(ctx.parsed.y * 100))}` } },
          },
          scales: {
            x: monthAxis(),
            y: {
              afterFit: (axis) => {
                axis.width = Y_AXIS_WIDTH;
              },
              ticks: { callback: moneyTick },
            },
          },
        };
      },
    },
    mounted() {
      if (typeof MutationObserver === 'undefined') return;
      this.themeObserver = new MutationObserver(() => {
        this.themeTick += 1;
      });
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    },
    beforeUnmount() {
      if (this.themeObserver) this.themeObserver.disconnect();
    },
  };
</script>

<style scoped>
  .book-chart {
    margin: 0 0 var(--space-md);
    min-width: 0;
  }

  .book-chart figcaption h3 {
    margin: 0 0 var(--space-2xs);
    font-size: var(--text-sm);
  }

  /* A sentence, left-aligned under the chart (#12282 ruling 4). */
  .stat__range {
    margin: var(--space-2xs) 0 0;
    font-size: var(--text-xs, 0.75rem);
    text-align: left;
  }

  .muted {
    color: var(--text-muted);
    margin: 0;
  }
</style>
