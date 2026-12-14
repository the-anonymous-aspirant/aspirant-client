// The Book as a PDF (system_3 #11512, #11497 item 13; operator c70883 on
// #10985; design ack on #11512). Everything that turns the Book tab's state
// into a file is here and pure: the pdfmake document, the file's name and the
// caption that says what the file will hold. The tab passes in its raw state
// and draws the result, so the file is made in the browser: no request is
// sent and nothing is written.
//
// The file holds the entries, not the CSV's grid of sums: each month the Book
// shows, newest first, with its totals, then its entries.
//
// The file is German and the tab stays English (operator c76636 on #11498,
// design conventions §3.178, system_3 #12415). Every word the file prints is
// made here from raw state (the selection, the presets, zir categories, each
// row's stored category and the month key), never handed in already written,
// so the glossary, the collision rule and the counting sentence are all in
// this one module and its tests reach them. The caption under the button and
// the Book's line after a download are screen strings, and stay English.

const RIGHT = 'right';

export const BOOK_PDF_BUTTON = 'Book entries (PDF)';
export const BOOK_PDF_NOT_LOADED = 'Available once the Book has loaded.';
// A Book row in another currency: listed, with its own amount, and not in
// any total (system_3 #12258).
export const NOT_COUNTED_ROW = 'Not counted: not in euros';

// ── File name ────────────────────────────────────────────────────────────

const TRANSLITERATIONS = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };

// A mirror of aspirant-server's fileNameSlug (invoicing_book_report.go):
// lowercase, German umlauts and ß spelled out, every run of anything that is
// not an ASCII letter or digit turned into one '-', trimmed at both ends.
export function fileNameSlug(name) {
  const lower = String(name || '')
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => TRANSLITERATIONS[c]);
  return lower.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// The built-in selections' names in a file, and their slugs (§3.178
// Decisions 3, 5 and 6).
const WORK_ONLY_ID = 'work_only';
const WORK_ONLY_WORD = 'Nur Arbeit';
const CUSTOM_WORD = 'Eigene Auswahl';
const BUILTIN_MARK = ' (vorgegeben)';
const CHANGED_MARK = ' (geändert)';

// The slugs of zir own presets' names. A built-in whose slug one of them
// gives reads "(vorgegeben)" in the title and `-vorgegeben` in the file name.
const ownPresetSlugs = (presets) => new Set((presets || []).filter((p) => !p.builtin).map((p) => fileNameSlug(p.name)));

// The preset of zirs the selection names, or undefined: Work only is found by
// its id, never by its name, and a deleted preset is no preset.
const ownPresetOf = (selection, presets) => (presets || []).find((p) => !p.builtin && p.id === selection.preset);

// A mirror of the server's bookSelectionFileName (invoicing_book_report.go,
// system_3 #12414): `nur-arbeit` for the built-in, found by its id; zir
// preset's slug, or `auswahl-<id>` when the name leaves nothing; and
// `eigene-auswahl` when no preset is named. A built-in's slug takes
// `-vorgegeben` when one of zir presets gives the same slug, and a changed
// selection takes `-geaendert` after it.
export function selectionFileName(selection, presets) {
  const own = ownPresetSlugs(presets);
  let name = '';
  if (selection.preset === WORK_ONLY_ID) {
    name = own.has('nur-arbeit') ? 'nur-arbeit-vorgegeben' : 'nur-arbeit';
  } else {
    const preset = ownPresetOf(selection, presets);
    if (preset) name = fileNameSlug(preset.name) || `auswahl-${preset.id}`;
  }
  if (!name) return own.has('eigene-auswahl') ? 'eigene-auswahl-vorgegeben' : 'eigene-auswahl';
  return selection.changed ? `${name}-geaendert` : name;
}

// The selection's name as the file writes it, by the same rule: "Nur Arbeit",
// "Nur Arbeit (vorgegeben)", zir preset's name as typed, "Eigene Auswahl",
// each with " (geändert)" when changed. A deleted preset reads as no preset.
export function fileSelectionName(selection, presets) {
  const own = ownPresetSlugs(presets);
  let name = '';
  if (selection.preset === WORK_ONLY_ID) {
    name = own.has(fileNameSlug(WORK_ONLY_WORD)) ? WORK_ONLY_WORD + BUILTIN_MARK : WORK_ONLY_WORD;
  } else {
    const preset = ownPresetOf(selection, presets);
    if (preset) name = preset.name;
  }
  if (!name) return own.has(fileNameSlug(CUSTOM_WORD)) ? CUSTOM_WORD + BUILTIN_MARK : CUSTOM_WORD;
  return selection.changed ? name + CHANGED_MARK : name;
}

// "2026-11-18-0907" and "2026-11-18", in Berlin time, as the server stamps
// its export names (exportFilename): two downloads on one day can be told
// apart (system_3 #9990).
function berlinParts(now) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return { day: `${get('year')}-${get('month')}-${get('day')}`, minute: `${get('hour')}${get('minute')}` };
}

// Eintraege-<Auswahl>[-monat-2026-07]-<YYYY-MM-DD-HHMM>.pdf, built as the
// CSV's name is (Auswertung-…, §3.178 Decision 5). The time keeps its ISO
// form, so downloads sort by when they were made (#9990).
export function bookPdfFileName({ selection, presets, monthKey = '', now }) {
  const stamp = berlinParts(now);
  const month = monthKey ? `-monat-${monthKey}` : '';
  return `Eintraege-${selectionFileName(selection, presets)}${month}-${stamp.day}-${stamp.minute}.pdf`;
}

// ── Caption ──────────────────────────────────────────────────────────────

// What the file will hold, said under the button before the press, with the
// count (§3.132 Decision 7). `loaded` is false before the Book has been
// read, or when it could not be: then the button is disabled and this is the
// reason (§3.114).
export function bookPdfCaption({ loaded, entries, selectionName, monthKey = '', monthLabel = '' }) {
  if (!loaded) return BOOK_PDF_NOT_LOADED;
  if (monthKey) {
    if (!entries) return `Nothing counted with ${selectionName} was paid in ${monthLabel}. The file says so.`;
    const lead = entries === 1 ? '1 entry' : `${entries} entries`;
    const verb = entries === 1 ? 'was' : 'were';
    return `${lead} counted with ${selectionName} that ${verb} paid in ${monthLabel}, with the month's totals`;
  }
  if (!entries) return `Nothing is counted with ${selectionName}. The file says so.`;
  const lead = entries === 1 ? '1 entry' : `${entries} entries`;
  return `${lead} counted with ${selectionName}, month by month, with each month's totals`;
}

// ── The file's words (§3.178 Decisions 2, 4 and 6) ─────────────────────

// Money in, by stored category. The two Others get two words, so a cell
// names its direction by itself.
export const INCOME_FILE_WORDS = Object.freeze({
  paid_work: 'Bezahlte Arbeit',
  gift: 'Geschenk',
  loan: 'Darlehen',
  refund: 'Erstattung erhalten',
  other: 'Sonstige Einnahmen',
  uncategorised: 'Ohne Kategorie',
});

// The expense starters and Private, by their stored name, as the server's
// table has them (aspirant-server `invoicing_file_words.go`).
export const EXPENSE_FILE_WORDS = Object.freeze({
  'materials and supplies': 'Material und Zubehör',
  'studio rent and energy': 'Studiomiete und Energie',
  'insurance and fees': 'Versicherungen und Beiträge',
  advertising: 'Werbung',
  travel: 'Reisekosten',
  'office and postage': 'Bürobedarf und Porto',
  'phone and internet': 'Telefon und Internet',
  advice: 'Beratung',
  training: 'Fortbildung',
  other: 'Sonstige Ausgaben',
  private: 'Privat',
});

// The money-in order the "Change what counts" group lists (bookSelection.js
// INCOME_ORDER), kept here so this module needs no other.
const INCOME_KEYS = Object.keys(INCOME_FILE_WORDS);

export const FILE_WORDS = Object.freeze({
  entries: 'Einträge',
  allMonths: 'alle Monate',
  paidIn: 'bezahlt im',
  madeOn: 'erstellt am',
  heads: Object.freeze({ paid_on: 'Bezahlt am', description: 'Wer und wofür', category: 'Kategorie', invoice: 'Rechnung', in: 'Einnahme', out: 'Ausgabe' }),
  totalIn: 'Einnahmen',
  totalOut: 'Ausgaben gesamt',
  result: 'Ergebnis',
  noEntries: 'Keine Einträge',
  allMonthsTotal: 'Alle Monate dieser Datei',
  // A row with no paid day falls in a group of its own (listGroups.js
  // groupByMonth). Design ack c82230 on system_3 #12415.
  noDate: 'Ohne Datum',
  // A row in another currency is listed, not counted (system_3 #12258).
  // Design ack c82230 on system_3 #12415.
  notCountedRow: 'Nicht gezählt: nicht in Euro',
});

export const pageFooterText = (current, count) => `Seite ${current} von ${count}`;

const GERMAN_MONTHS = Object.freeze(['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']);

// §3.178 Decision 4's short months, for a row dated by its month.
const GERMAN_MONTHS_SHORT = Object.freeze(['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.']);

// "2026-10" (or a day in it) -> "Okt. 2026".
export function fileShortMonth(key) {
  const m = /^(\d{4})-(\d{2})/.exec(String(key || ''));
  return m ? `${GERMAN_MONTHS_SHORT[Number(m[2]) - 1]} ${m[1]}` : '';
}

// "2026-07" -> "Juli 2026"; '' -> the undated group's word.
export function fileMonth(key) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(key || ''));
  if (!m) return FILE_WORDS.noDate;
  return `${GERMAN_MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

// A stored day, "2026-11-03" or "2026-11-03T00:00:00Z" -> "03.11.2026", read
// from its digits so no zone can move it.
export function fileDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

// "1.234,56 €" as the invoice PDF's FormatEuro prints it; another currency
// by its code, "100,00 USD". A negative amount carries U+2212, so an Ausgabe
// reads "−45,00 €" (§3.140 Decision 2).
export function fileMoney(cents, currency = 'EUR') {
  const value = Math.round(Number(cents) || 0);
  const abs = Math.abs(value);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const symbol = !currency || currency === 'EUR' ? '€' : currency;
  return `${value < 0 ? '−' : ''}${whole},${String(abs % 100).padStart(2, '0')} ${symbol}`;
}

// ── A word of the app's never shares a name with one of zirs (Decision 3) ──

// Names compare ignoring capitals and spaces at the ends, as the server's
// fileWordKey does.
const wordKey = (word) => String(word || '').trim().toLowerCase();
const SUFFIX = ' (vorgegeben)';

// The app's words, each with "(vorgegeben)" when one of zir own categories
// has its name. Zir categories are every one the server lists that is not a
// starter or Private, removed ones and uncounted ones included.
function appWordLabel(categories) {
  const own = new Set((categories || []).filter((c) => !c.builtin).map((c) => wordKey(c.name)));
  return (word) => (own.has(wordKey(word)) ? word + SUFFIX : word);
}

// German order for the counting sentence's names (Decision 6).
const deCollator = new Intl.Collator('de');

// "A", "A oder B", "A, B oder C".
function oderList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} oder ${items[items.length - 1]}`;
}

// Everything the file says that depends on zir selection, presets and
// categories, made once: the selection's name, a row's category cell, the
// totals' words and the counting sentence.
//   selection  { preset, changed, income, expense_all, expense }
//   presets    [{ id, name, builtin }]
//   categories zir expense categories as the server lists them,
//              [{ name, builtin, removed_at }]; read before the press.
export function bookFileWords({ selection, presets, categories }) {
  const label = appWordLabel(categories);
  // A starter's stored name, or Private; a category of zirs is not in the
  // table. The server's list decides, as on the screen.
  const isStarter = (name) => {
    const c = (categories || []).find((x) => x.name === name);
    return c ? !!c.builtin : Object.prototype.hasOwnProperty.call(EXPENSE_FILE_WORDS, name);
  };
  const expenseWord = (name) => (isStarter(name) && EXPENSE_FILE_WORDS[name] ? label(EXPENSE_FILE_WORDS[name]) : name);
  const incomeWord = (key) => (INCOME_FILE_WORDS[key] ? label(INCOME_FILE_WORDS[key]) : key);
  const name = fileSelectionName(selection, presets);
  // The same set "(vorgegeben)" is decided against: every category of zirs
  // the server lists, removed ones included (#12411 ruling 8).
  const own = new Set((categories || []).filter((c) => !c.builtin).map((c) => wordKey(c.name)));
  const feeLabel = (source) => {
    const word = FEE_FILE_WORDS[source] || source;
    return own.has(wordKey(word)) ? word + FEE_CLASH_MARK : word;
  };

  const sorted = (words) => [...words].sort(deCollator.compare);
  const income = sorted(INCOME_KEYS.filter((k) => selection.income.includes(k)).map(incomeWord));
  const incomeArm = !income.length ? 'keine Zahlungen' : income.length === 1 ? `Zahlungen der Kategorie ${income[0]}` : `Zahlungen der Kategorien ${oderList(income)}`;
  let expenseArm;
  if (selection.expense_all) {
    expenseArm = `alle Kategorien außer ${label(EXPENSE_FILE_WORDS.private)}`;
  } else {
    const expense = sorted(selection.expense.map(expenseWord));
    expenseArm = !expense.length ? 'keine Kategorie' : expense.length === 1 ? `die Kategorie ${expense[0]}` : `die Kategorien ${oderList(expense)}`;
  }

  return {
    selectionName: name,
    feeLabel,
    category: (row) => {
      if (isFee(row)) return feeFollowsFileWord(row.payments);
      // A refund or reversal follows its payment (ruling 8), with the app's
      // "(vorgegeben)" when one of zir categories has the same name.
      if (row.follows) return label(FOLLOWS_FILE_WORD);
      return row.direction === 'in' ? incomeWord(row.category) : expenseWord(row.category);
    },
    totalIn: label(FILE_WORDS.totalIn),
    totalOut: label(FILE_WORDS.totalOut),
    result: label(FILE_WORDS.result),
    countingSentence: `Gezählt mit ${name}: bei den Einnahmen ${incomeArm}, bei den Ausgaben ${expenseArm}.`,
  };
}

// The continuation, for payments the selection leaves Uncategorised.
export function uncategorisedFileLine(n) {
  if (!n) return '';
  return n === 1 ? '1 Zahlung ist noch ohne Kategorie und wird nicht gezählt.' : `${n} Zahlungen sind noch ohne Kategorie und werden nicht gezählt.`;
}

// The rows left out for their currency, in the bookkeeping CSV's words
// (aspirant-server notCountedLine): "Nicht enthalten: 2 Einträge in anderer
// Währung (USD)", or "in anderen Währungen (GBP, USD)" for two or more.
export function notCountedFileLine(rows) {
  const other = rows.filter((r) => r.counted === false);
  if (!other.length) return '';
  const codes = [...new Set(other.map((r) => r.currency))].sort();
  const entries = other.length === 1 ? '1 Eintrag' : `${other.length} Einträge`;
  const where = codes.length > 1 ? 'in anderen Währungen' : 'in anderer Währung';
  return `Nicht enthalten: ${entries} ${where} (${codes.join(', ')})`;
}

// ── Document ─────────────────────────────────────────────────────────────

// A cell reads as the tab's does: "who · what", and "—" when both are empty.
// A refund or reversal row's What, in the file's German (system_3 #12350,
// ruling 8; design c77048): its kind, and its payment's day.
export const FOLLOWING_FILE_WORDS = Object.freeze({
  refund_paid: 'Erstattung gezahlt',
  reversal: 'Rückbuchung',
  reversal_returned: 'Rückbuchung zurückerhalten',
});
export const FOLLOWS_FILE_WORD = 'Folgt der Zahlung';

// A month's fee row (system_3 #12411 ruling 6), in the file's German (design
// c77047): the provider's fees, how many payments they were taken from, and
// the payments they follow. The screen's English row is not printed.
export const FEE_FILE_WORDS = Object.freeze({ paypal: 'PayPal-Gebühren', n26: 'N26-Gebühren' });
// A category of zirs with the same name: §3.177's mark, kept (c77047).
export const FEE_CLASH_MARK = ' (aus Zahlungen)';
export const feeFromFileWords = (n) => (n === 1 ? 'aus 1 Zahlung' : `aus ${n} Zahlungen`);
export const feeFollowsFileWord = (n) => (n === 1 ? FOLLOWS_FILE_WORD : 'Folgt den Zahlungen');
// The counting line's sentence while the file holds a fee row (c77047).
export const FEES_FILE_SENTENCE = 'Die Gebühren, die von diesen Zahlungen einbehalten wurden, zählen zu den Ausgaben.';
const isFee = (row) => row.type === 'fee';
const followingWhat = (row) => `${FOLLOWING_FILE_WORDS[row.refund.kind] || row.refund.kind}, Zahlung vom ${fileDay(row.follows.paid_on)}`;

const whoAndWhat = (row) => {
  if (row.follows) return [row.who, followingWhat(row)].filter(Boolean).join(' · ');
  if (row.who && row.what) return `${row.who} · ${row.what}`;
  return row.who || row.what || '—';
};

// In, Out and Result over a month's rows: only the rows in euros count
// (system_3 #12258), the rule the tab's totals use.
function totalsOf(rows) {
  let inCents = 0;
  let outCents = 0;
  for (const row of rows) {
    if (row.counted === false) continue;
    if (row.type === 'in') inCents += row.amount_cents;
    else outCents += row.amount_cents;
  }
  return { inCents, outCents, resultCents: inCents - outCents };
}

// Every Ausgabe figure carries its minus sign, in the rows and in every
// total: on paper red may print as grey, and colour is never the only signal
// (§3.140 Decision 2).
const totalsText = (t, words) => `${words.totalIn} ${fileMoney(t.inCents)}    ${words.totalOut} ${fileMoney(-t.outCents)}    ${words.result} ${fileMoney(t.resultCents)}`;

// The tab's columns, in the tab's order. Fixed widths, so the columns line up
// from month to month down the page; "Wer und wofür" takes what is left and
// wraps. The widths are as built: the widest of the app's words in the
// category cell, "Versicherungen", is 62.6pt of its 84pt (§3.178 Decision 6).
function columns(withInvoice) {
  const h = FILE_WORDS.heads;
  return [
    { key: 'paid_on', label: h.paid_on, width: 56 },
    { key: 'description', label: h.description, width: '*' },
    { key: 'category', label: h.category, width: 84 },
    ...(withInvoice ? [{ key: 'invoice', label: h.invoice, width: 56 }] : []),
    { key: 'in', label: h.in, width: 62, alignment: RIGHT },
    { key: 'out', label: h.out, width: 62, alignment: RIGHT },
  ];
}

function cell(col, row, words) {
  switch (col.key) {
    case 'paid_on':
      return { text: isFee(row) ? fileShortMonth(row.paid_on) : fileDay(row.paid_on), noWrap: true };
    case 'description':
      // The provider's fees in body ink, then from how many payments, muted.
      if (isFee(row)) return { text: [words.feeLabel(row.source), { text: ` · ${feeFromFileWords(row.payments)}`, style: 'muted' }] };
      // A row in another currency is listed, not counted, and says so as
      // the Book does (system_3 #12258).
      if (row.counted === false) return { text: [whoAndWhat(row), { text: `\n${FILE_WORDS.notCountedRow}`, style: 'muted' }] };
      return { text: whoAndWhat(row) };
    case 'category':
      return { text: words.category(row) || '' };
    case 'invoice':
      return { text: (row.issuedInvoice && row.issuedInvoice.number) || '' };
    case 'in':
      return { text: row.type === 'in' ? fileMoney(row.amount_cents, row.currency) : '', alignment: RIGHT, noWrap: true };
    default:
      return { text: row.type === 'out' || isFee(row) ? fileMoney(-row.amount_cents, row.currency) : '', alignment: RIGHT, noWrap: true };
  }
}

// One month: a table whose first header row is the month's name and totals,
// and whose second is the column heads. Both repeat on every page the month
// runs over, and at least one entry stays with them, so a month's heading is
// never the last line of a page.
function monthTable(month, cols, words) {
  // One cell across the table, so the heading's width never sizes a column.
  const heading = [
    {
      colSpan: cols.length,
      columns: [
        { text: fileMonth(month.key), style: 'month', width: 'auto', noWrap: true },
        { text: totalsText(totalsOf(month.rows), words), style: 'monthTotals', alignment: RIGHT, margin: [0, 1.5, 0, 0] },
      ],
    },
    ...Array.from({ length: cols.length - 1 }, () => ({})),
  ];
  const head = cols.map((c) => ({ text: c.label, style: 'th', alignment: c.alignment }));
  const body = month.rows.map((row) => cols.map((c) => cell(c, row, words)));
  return {
    table: { headerRows: 2, keepWithHeaderRows: 1, dontBreakRows: true, widths: cols.map((c) => c.width), body: [heading, head, ...body] },
    layout: 'lightHorizontalLines',
    margin: [0, 14, 0, 0],
  };
}

// A month with no entries keeps its heading and says so, as on the tab.
function emptyMonth(month) {
  return {
    unbreakable: true,
    stack: [
      { text: fileMonth(month.key), style: 'month' },
      { text: FILE_WORDS.noEntries, style: 'muted', margin: [0, 2, 0, 0] },
    ],
    margin: [0, 14, 0, 0],
  };
}

// ── What the font cannot print (system_3 #12323) ───────────────────────

// The texts a row puts on the page from the Book: the cells "Wer und wofür",
// "Kategorie" and "Rechnung" (the date and the amounts are the app's own).
const rowTexts = (row, words) =>
  isFee(row)
    ? [words.feeLabel(row.source), words.category(row)]
    : [whoAndWhat(row), words.category(row) || '', (row.issuedInvoice && row.issuedInvoice.number) || ''];

// How many entries, and whether the title, hold a character `has` cannot
// print (`unprintable` from fontCoverage.js does the counting by
// user-seen character). Every text the file prints from the Book is checked
// (review point 2); the file is made either way (ruling 1).
export function unprintableIn({ months, words, has, unprintable }) {
  const entries = months.reduce((n, m) => n + (m.rows || []).filter((row) => rowTexts(row, words).some((t) => unprintable(t, has).length)).length, 0);
  return { entries, title: unprintable(words.selectionName, has).length > 0 };
}

// The file's sentence (ruling 2, review point 1: words, since the font has
// no box glyph to show), in §3.178 Decision 6's German. The forms naming the
// title are design's, c82230 on system_3 #12415.
export function unprintableFileLine({ entries, title }) {
  if (!entries && !title) return '';
  const tail = 'Sie erscheinen als leere Kästchen.';
  const one = entries === 1 ? '1 Eintrag' : `${entries} Einträge`;
  if (!title) {
    return entries === 1
      ? `1 Eintrag enthält Zeichen, die diese Datei nicht drucken kann. ${tail} In der App steht er vollständig.`
      : `${one} enthalten Zeichen, die diese Datei nicht drucken kann. ${tail} In der App stehen sie vollständig.`;
  }
  if (!entries) return `Der Titel enthält Zeichen, die diese Datei nicht drucken kann. ${tail} In der App steht er vollständig.`;
  return `Der Titel und ${one} enthalten Zeichen, die diese Datei nicht drucken kann. ${tail} In der App stehen sie vollständig.`;
}

// The Book's line after the download (ruling 3, as settled in #12315). A
// screen string: it stays English.
export function unprintableBookLine({ entries, title }) {
  if (!entries && !title) return '';
  const who = [title ? 'its title' : '', entries ? `${entries} ${entries === 1 ? 'entry' : 'entries'}` : ''].filter(Boolean).join(' and ');
  const verb = entries === 1 && !title ? 'holds' : title && !entries ? 'holds' : 'hold';
  return `The PDF was made. ${who.charAt(0).toUpperCase()}${who.slice(1)} ${verb} characters it cannot print (shown as empty boxes).`;
}

// months: the month groups to print, newest first, each { key, rows, empty },
//   key "2026-07" ('' for the undated group). A row is the Book's own:
//   { type, direction, category (stored), paid_on, who, what, issuedInvoice,
//   amount_cents, currency, counted }.
// words: from bookFileWords.
// monthKey: the one month the file is for, or '' for every month.
// madeOn: the day the file is made, "2026-11-18" (Berlin).
// uncategorised: how many payments the selection leaves Uncategorised.
// withInvoice: the tab has the Invoice column (system_3 #11509).
// unprintable: { entries, title } from unprintableIn, or null.
export function bookPdfDoc({ months, words, monthKey = '', madeOn, uncategorised = 0, withInvoice = false, unprintable = null }) {
  const cols = columns(withInvoice);
  const scope = monthKey ? `${FILE_WORDS.paidIn} ${fileMonth(monthKey)}` : FILE_WORDS.allMonths;
  const title = `${FILE_WORDS.entries} · ${words.selectionName} · ${scope} · ${FILE_WORDS.madeOn} ${fileDay(madeOn)}`;
  const total = months.reduce(
    (t, m) => {
      const s = totalsOf(m.rows || []);
      return { inCents: t.inCents + s.inCents, outCents: t.outCents + s.outCents };
    },
    { inCents: 0, outCents: 0 },
  );
  total.resultCents = total.inCents - total.outCents;
  const notCounted = notCountedFileLine(months.flatMap((m) => m.rows || []));
  // Second, while a month of the file has a fee row (#12411 ruling 7).
  const fees = months.some((m) => (m.rows || []).some(isFee)) ? FEES_FILE_SENTENCE : '';

  const content = [
    { text: title, style: 'title' },
    // What is left out comes directly after what counts: rows in another
    // currency (design ack c76261 on system_3 #12258), then Uncategorised.
    // The CSV's line has no full stop; here it runs on, so it takes one.
    { text: [words.countingSentence, fees, notCounted ? `${notCounted}.` : '', uncategorisedFileLine(uncategorised)].filter(Boolean).join(' '), style: 'counting', margin: [0, 4, 0, 0] },
  ];
  // Where the file says what it counts and leaves out (ruling 2).
  const lost = unprintable ? unprintableFileLine(unprintable) : '';
  if (lost) content.push({ text: lost, style: 'counting', margin: [0, 2, 0, 0] });
  if (!months.length) content.push({ text: FILE_WORDS.noEntries, style: 'muted', margin: [0, 14, 0, 0] });
  for (const month of months) content.push(month.empty || !(month.rows || []).length ? emptyMonth(month) : monthTable(month, cols, words));
  // A total is labelled with what it totals, and is left out when the file
  // holds one month: one month's total twice is one figure with two names.
  if (months.length > 1) {
    content.push({
      unbreakable: true,
      stack: [
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.75 }] },
        {
          columns: [
            { text: FILE_WORDS.allMonthsTotal, style: 'month', width: 'auto' },
            { text: totalsText(total, words), style: 'monthTotals', alignment: RIGHT },
          ],
          margin: [0, 6, 0, 0],
        },
        // Again under the total, for a reader who turns straight to it.
        ...(notCounted ? [{ text: notCounted, style: 'counting', margin: [0, 4, 0, 0] }] : []),
      ],
      margin: [0, 18, 0, 0],
    });
  }

  return {
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [40, 44, 40, 48],
    info: { title },
    defaultStyle: { fontSize: 9, lineHeight: 1.15 },
    styles: {
      title: { fontSize: 13, bold: true },
      counting: { fontSize: 9, color: '#444444' },
      month: { fontSize: 10.5, bold: true },
      monthTotals: { fontSize: 9 },
      th: { bold: true, color: '#444444', fontSize: 8.5 },
      muted: { color: '#666666' },
    },
    footer: (currentPage, pageCount) => ({
      text: pageFooterText(currentPage, pageCount),
      alignment: 'center',
      fontSize: 8,
      color: '#666666',
      margin: [0, 18, 0, 0],
    }),
    content,
  };
}

// The one entry point from the tab's raw state: the words, the document, what
// the font cannot print and the file's name. `has` and `unprintable` come
// from fontCoverage.js; without them nothing is checked.
export function bookPdfFromState({ selection, presets, categories, months, monthKey = '', madeOn, uncategorised = 0, withInvoice = false, now, has = null, unprintable = null }) {
  const words = bookFileWords({ selection, presets, categories });
  const lost = has && unprintable ? unprintableIn({ months, words, has, unprintable }) : null;
  const doc = bookPdfDoc({ months, words, monthKey, madeOn, uncategorised, withInvoice, unprintable: lost });
  return { doc, lost, words, fileName: bookPdfFileName({ selection, presets, monthKey, now }) };
}
