// The month axis and money ticks the Invoices and Book charts share (system_3
// #12282).

// Compact money ticks, one decimal at most (§3.120 Q4), written one way: a
// whole thousand drops its ".0", so "€1k" stands beside "€800" and "€1.2k"
// (#12282 review, point 2).
export function moneyTick(v) {
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  const compact = (n, unit) => `${sign}€${Math.round(n * 10) / 10}${unit}`;
  if (a >= 1e6) return compact(a / 1e6, 'M');
  if (a >= 1000) return compact(a / 1000, 'k');
  return `${sign}€${Math.round(a)}`;
}

// A month label never rotates (§3.122 P10). It wraps, "Jun" over "2026", and
// only if the wrapped labels still collide does Chart.js leave some out,
// evenly (#12282 ruling 1, with the review's point 3). The data keeps the
// one-line "Jun 2026", so a tooltip and the data-labels attribute read as
// before.
export function monthAxis() {
  return {
    offset: true,
    ticks: {
      maxRotation: 0,
      minRotation: 0,
      autoSkip: true,
      autoSkipPadding: 8,
      callback(value) {
        return String(this.getLabelForValue(value)).split(' ');
      },
    },
  };
}

// Records, on the chart's wrapper, the month labels' rotation, the months the
// axis prints and the money ticks, so a test can read them (Chart.js itself
// is not reachable from the page).
export const axisProbe = {
  id: 'axisProbe',
  afterLayout(chart) {
    const el = chart.canvas && chart.canvas.parentElement;
    const { x, y } = chart.scales || {};
    if (!el || !x) return;
    const text = (t) => (Array.isArray(t.label) ? t.label.join(' ') : String(t.label));
    el.dataset.labelRotation = String(x.labelRotation || 0);
    el.dataset.shownMonths = x.ticks.map(text).join(',');
    if (y) el.dataset.yTicks = y.ticks.map(text).join(',');
  },
};

// Records, on the chart's wrapper, where each bar is drawn: per dataset, one
// [x centre, top, base, width] per month, in CSS pixels. A test samples the
// canvas there to see that a month at zero still draws its mark (system_3
// #12888).
export const barProbe = {
  id: 'barProbe',
  afterDatasetsDraw(chart) {
    const el = chart.canvas && chart.canvas.parentElement;
    if (!el) return;
    const round = (n) => Math.round(n * 10) / 10;
    el.dataset.bars = JSON.stringify(
      chart.data.datasets.map((_, i) => chart.getDatasetMeta(i).data.map((b) => [b.x, b.y, b.base, b.width].map(round)))
    );
  },
};

// The height in pixels of the mark a month at zero draws (system_3 #12888,
// §3.79): a bar at zero has no height in Chart.js, so a zero month read the
// same as a month with no data. Every bar chart on Invoicing gives its bars
// `minBarLength: ZERO_MARK_PX`, so a zero month is drawn one way on every tab
// (the Book since #12888, Invoices since #14329, UX walk AM.6).
export const ZERO_MARK_PX = 2;
