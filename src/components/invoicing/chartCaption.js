import { MONTHS_SHORT } from './api.js';

// The part of an Invoices bar chart's caption that compares the months
// (system_3 #12363, from design task #12361). "Income per month" and
// "Invoices issued per month" both print it; the acceptance table of 37
// states is tests/e2e/fixtures/chart_captions.json.
//
// 1. The current month is a part of a month. It is never the lowest. It is
//    the highest only when it is already above every other month, later ones
//    included ("highest €900.00 in Sep so far"); otherwise it has a sentence
//    of its own after the others ("Sep so far: €90.00."). Off the axis,
//    nothing is said of it.
// 2. The other months are compared: "Lowest …, highest …." when they differ
//    or the current month is above them, else "{figure} in {months}.".
// 3. {months} names every month with that figure, up to three, in the axis's
//    order; four or more are counted ("each of 4 months").
// 4. On an axis of more than twelve months a named month carries its year,
//    since a name could then be two months. The current month never does:
//    "so far" says which one it is.

const shortName = (key) => MONTHS_SHORT[Number(key.slice(5, 7)) - 1];

function listMonths(names) {
  if (names.length > 3) return `each of ${names.length} months`;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * @param {object} a
 * @param {number[]} a.values one figure per month, in the axis's order
 * @param {string[]} a.months the axis's month keys, "YYYY-MM"
 * @param {number} a.currentIndex the current month's index, or -1 when it is not on the axis
 * @param {(v: number) => string} a.fmt writes a figure ("€350.00", "2 invoices")
 * @returns {string} the sentences, or '' for an empty axis
 */
export function comparedMonths({ values, months, currentIndex, fmt }) {
  if (!values.length) return '';
  const withYear = months.length > 12;
  const name = (i) => (withYear ? `${shortName(months[i])} ${months[i].slice(0, 4)}` : shortName(months[i]));
  const hasCurrent = currentIndex >= 0 && currentIndex < values.length;
  const others = values.map((_, i) => i).filter((i) => !(hasCurrent && i === currentIndex));
  const current = hasCurrent ? `${shortName(months[currentIndex])} so far: ${fmt(values[currentIndex])}.` : '';
  if (!others.length) return current;

  const figures = others.map((i) => values[i]);
  const lo = Math.min(...figures);
  const hi = Math.max(...figures);
  const monthsAt = (v) => listMonths(others.filter((i) => values[i] === v).map(name));

  if (hasCurrent && values[currentIndex] > hi) {
    return `Lowest ${fmt(lo)} in ${monthsAt(lo)}, highest ${fmt(values[currentIndex])} in ${shortName(months[currentIndex])} so far.`;
  }
  const compared = lo !== hi ? `Lowest ${fmt(lo)} in ${monthsAt(lo)}, highest ${fmt(hi)} in ${monthsAt(hi)}.` : `${fmt(lo)} in ${monthsAt(lo)}.`;
  return current ? `${compared} ${current}` : compared;
}
