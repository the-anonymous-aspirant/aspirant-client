// A day, as the Invoices app stores it, keys it and writes it (system_3
// #12290). No imports, so a spec can load it as a unit.

// The app's month names, the charts' axes' too. Its own table, not the
// browser's: en-GB in current Chromium says "Sept" (#12290 review 4).
export const MONTHS_SHORT = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

// Dates arrive as ISO timestamps at UTC midnight for a calendar day: the
// day itself, "2026-11-23", not a local-time shift of it. This is the day as
// data, for a date field's value, a key or a comparison; it is not written
// on screen (writtenDay is).
export function formatDay(iso) {
  if (!iso) return '';
  return String(iso).slice(0, 10);
}

// The calendar day of a moment in zir calendar (Berlin), as data:
// "2026-11-06" (system_3 #10003). sv-SE is the locale whose date format is
// exactly YYYY-MM-DD.
export function formatBerlinDay(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// The one written form of a day on screen (system_3 #12290, §3.173
// Decision 16): "23 Nov 2026", "3 Nov 2026". Read from the stored day's
// digits, so no browser's zone can move it to the day before. Lists, cards,
// dialog lines, captions, summaries and accessible names use it; sorting,
// grouping, keys and date fields keep the stored day (formatDay). A time is
// not a day: an absolute time stays as §3.120 Q5 has it.
export function writtenDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(formatDay(iso));
  if (!m) return '';
  const month = MONTHS_SHORT[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : '';
}

// A moment's day in zir calendar (Berlin), written: a cancellation, a
// client added, a kept copy's last day.
export function writtenBerlinDay(iso) {
  return writtenDay(formatBerlinDay(iso));
}
