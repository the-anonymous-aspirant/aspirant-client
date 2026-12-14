import { test, expect } from '@playwright/test';
import {
  EXPENSE_FILE_WORDS,
  FILE_WORDS,
  INCOME_FILE_WORDS,
  bookFileWords,
  bookPdfFileName,
  bookPdfFromState,
  fileDay,
  fileMoney,
  fileMonth,
  notCountedFileLine,
  pageFooterText,
  uncategorisedFileLine,
  unprintableFileLine,
} from '../../src/components/invoicing/bookPdf.js';
import { feeRowsByMonth } from '../../src/components/invoicing/bookFees.js';

/** The Book entries PDF speaks German (§3.178, system_3 #12415): its
 *  glossary, its sentences and its file name, built from the tab's raw state
 *  by one entry point. The tab itself stays English; the Book spec
 *  (invoicing-book.spec.ts) presses the button. These run in Node, with no
 *  page. */

type Json = Record<string, any>;

const STARTERS = [
  'materials and supplies', 'studio rent and energy', 'insurance and fees', 'advertising',
  'travel', 'office and postage', 'phone and internet', 'advice', 'training', 'other',
];
const INCOME = ['paid_work', 'gift', 'loan', 'refund', 'other', 'uncategorised'];
const WORK_ONLY = { id: 'work_only', name: 'Work only', builtin: true, income: ['paid_work'], expense_all: true, expense: [] };
const workOnly = (over: Json = {}) => ({ preset: 'work_only', changed: false, income: ['paid_work'], expense_all: true, expense: [], ...over });
const NOW = new Date('2026-01-05T08:07:00Z'); // 09:07 in Berlin

// The server's list: every starter and Private as built-ins, and three of
// zirs: two that share a word with the app's, one typed in English.
const CATEGORIES = [
  ...STARTERS.map((name) => ({ name, builtin: true })),
  { name: 'private', builtin: true },
  { name: 'Reisekosten', builtin: false },
  { name: 'Privat', builtin: false },
  { name: 'Fees for the gallery', builtin: false },
];

test.describe('#12415 the file\'s words, word for word', () => {
  test('the glossary', () => {
    expect(INCOME_FILE_WORDS).toEqual({
      paid_work: 'Bezahlte Arbeit',
      gift: 'Geschenk',
      loan: 'Darlehen',
      refund: 'Erstattung erhalten',
      other: 'Sonstige Einnahmen',
      uncategorised: 'Ohne Kategorie',
    });
    expect(EXPENSE_FILE_WORDS).toEqual({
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
    expect(FILE_WORDS).toMatchObject({
      entries: 'Einträge',
      allMonths: 'alle Monate',
      paidIn: 'bezahlt im',
      madeOn: 'erstellt am',
      heads: { paid_on: 'Bezahlt am', description: 'Wer und wofür', category: 'Kategorie', invoice: 'Rechnung', in: 'Einnahme', out: 'Ausgabe' },
      totalIn: 'Einnahmen',
      totalOut: 'Ausgaben gesamt',
      result: 'Ergebnis',
      noEntries: 'Keine Einträge',
      allMonthsTotal: 'Alle Monate dieser Datei',
    });
    expect(pageFooterText(2, 5)).toBe('Seite 2 von 5');
  });

  test('days, months and money', () => {
    expect(fileDay('2026-11-03')).toBe('03.11.2026');
    expect(fileDay('2026-11-03T00:00:00Z')).toBe('03.11.2026');
    expect(['2026-01', '2026-02', '2026-03', '2026-05', '2026-06', '2026-07', '2026-10', '2026-12'].map(fileMonth)).toEqual([
      'Januar 2026', 'Februar 2026', 'März 2026', 'Mai 2026', 'Juni 2026', 'Juli 2026', 'Oktober 2026', 'Dezember 2026',
    ]);
    expect(fileMoney(123456)).toBe('1.234,56 €');
    expect(fileMoney(-4500)).toBe('−45,00 €'); // U+2212
    expect(fileMoney(0)).toBe('0,00 €');
    expect(fileMoney(123456789)).toBe('1.234.567,89 €');
    expect(fileMoney(10000, 'USD')).toBe('100,00 USD');
  });

  test('each arm of the counting sentence', () => {
    const sentence = (over: Json, categories: Json[] = []) => bookFileWords({ selection: workOnly(over), presets: [WORK_ONLY], categories }).countingSentence;
    expect(sentence({})).toBe('Gezählt mit Nur Arbeit: bei den Einnahmen Zahlungen der Kategorie Bezahlte Arbeit, bei den Ausgaben alle Kategorien außer Privat.');
    // Several, in German order, "A, B oder C".
    expect(sentence({ changed: true, income: ['paid_work', 'gift', 'refund'], expense_all: false, expense: ['travel', 'advertising', 'insurance and fees'] })).toBe(
      'Gezählt mit Nur Arbeit (geändert): bei den Einnahmen Zahlungen der Kategorien Bezahlte Arbeit, Erstattung erhalten oder Geschenk, bei den Ausgaben die Kategorien Reisekosten, Versicherungen und Beiträge oder Werbung.',
    );
    expect(sentence({ changed: true, income: ['paid_work', 'gift'], expense_all: false, expense: ['travel'] })).toBe(
      'Gezählt mit Nur Arbeit (geändert): bei den Einnahmen Zahlungen der Kategorien Bezahlte Arbeit oder Geschenk, bei den Ausgaben die Kategorie Reisekosten.',
    );
    expect(sentence({ changed: true, income: [], expense_all: false, expense: [] })).toBe(
      'Gezählt mit Nur Arbeit (geändert): bei den Einnahmen keine Zahlungen, bei den Ausgaben keine Kategorie.',
    );
    // A category of zirs reads as typed.
    expect(sentence({ changed: true, expense_all: false, expense: ['Fees for the gallery'] }, CATEGORIES)).toBe(
      'Gezählt mit Nur Arbeit (geändert): bei den Einnahmen Zahlungen der Kategorie Bezahlte Arbeit, bei den Ausgaben die Kategorie Fees for the gallery.',
    );
  });

  test('the continuation, the not-counted line and the unprintable sentence', () => {
    expect(uncategorisedFileLine(0)).toBe('');
    expect(uncategorisedFileLine(1)).toBe('1 Zahlung ist noch ohne Kategorie und wird nicht gezählt.');
    expect(uncategorisedFileLine(3)).toBe('3 Zahlungen sind noch ohne Kategorie und werden nicht gezählt.');

    const usd = { counted: false, currency: 'USD' };
    const gbp = { counted: false, currency: 'GBP' };
    expect(notCountedFileLine([{ counted: true, currency: 'EUR' }])).toBe('');
    expect(notCountedFileLine([usd])).toBe('Nicht enthalten: 1 Eintrag in anderer Währung (USD)');
    expect(notCountedFileLine([usd, usd])).toBe('Nicht enthalten: 2 Einträge in anderer Währung (USD)');
    expect(notCountedFileLine([usd, gbp, usd])).toBe('Nicht enthalten: 3 Einträge in anderen Währungen (GBP, USD)');

    const tail = 'Sie erscheinen als leere Kästchen.';
    expect(unprintableFileLine({ entries: 1, title: false })).toBe(`1 Eintrag enthält Zeichen, die diese Datei nicht drucken kann. ${tail} In der App steht er vollständig.`);
    expect(unprintableFileLine({ entries: 2, title: false })).toBe(`2 Einträge enthalten Zeichen, die diese Datei nicht drucken kann. ${tail} In der App stehen sie vollständig.`);
    expect(unprintableFileLine({ entries: 0, title: true })).toBe(`Der Titel enthält Zeichen, die diese Datei nicht drucken kann. ${tail} In der App steht er vollständig.`);
    expect(unprintableFileLine({ entries: 1, title: true })).toBe(`Der Titel und 1 Eintrag enthalten Zeichen, die diese Datei nicht drucken kann. ${tail} In der App stehen sie vollständig.`);
    expect(unprintableFileLine({ entries: 2, title: true })).toBe(`Der Titel und 2 Einträge enthalten Zeichen, die diese Datei nicht drucken kann. ${tail} In der App stehen sie vollständig.`);
  });
});

test.describe('#12415 no English in the file the module writes', () => {
  // Who and what are typed values; they are kept out of the scan by being
  // dashes ("—" when both are empty) or German.
  let id = 0;
  const income = (category: string, paid_on: string, over: Json = {}) => ({ id: ++id, type: 'in', direction: 'in', category, paid_on, who: '', what: '', amount_cents: 123456, currency: 'EUR', ...over });
  const expense = (category: string, paid_on: string, over: Json = {}) => ({ id: ++id, type: 'out', direction: 'out', category, paid_on, who: '', what: '', amount_cents: 4500, currency: 'EUR', ...over });
  // Every money-in category, every starter, Private and zir three, spread
  // over the months whose German name differs from the English; March is
  // empty.
  const MONTHS = [
    { key: '2026-12', rows: [expense('travel', '2026-12-20'), expense('Reisekosten', '2026-12-18'), expense('Fees for the gallery', '2026-12-02')] },
    { key: '2026-10', rows: INCOME.map((c, i) => income(c, `2026-10-${String(10 + i).padStart(2, '0')}`)) },
    { key: '2026-07', rows: STARTERS.slice(0, 5).map((c, i) => expense(c, `2026-07-${String(10 + i).padStart(2, '0')}`)) },
    { key: '2026-06', rows: STARTERS.slice(5).map((c, i) => expense(c, `2026-06-${String(10 + i).padStart(2, '0')}`)) },
    { key: '2026-05', rows: [expense('private', '2026-05-04'), expense('Privat', '2026-05-05')] },
    { key: '2026-03', rows: [] },
    { key: '2026-02', rows: [income('paid_work', '2026-02-27', { amount_cents: 10000, currency: 'USD', counted: false })] },
    { key: '2026-01', rows: [income('paid_work', '2026-01-07')] },
  ];
  // Zir presets, named as the app's words are.
  const PRESETS = [WORK_ONLY, { id: 'p1', name: 'Nur Arbeit', builtin: false }];

  // Every text the module puts on a page: the title, the content's texts and
  // the footer.
  function textsOf(doc: Json): string[] {
    const out: string[] = [doc.info.title, doc.footer(1, 3).text];
    const walk = (n: any): void => {
      if (n == null) return;
      if (typeof n === 'string') return void out.push(n);
      if (Array.isArray(n)) return n.forEach(walk);
      if (typeof n === 'object') {
        if ('text' in n) walk(n.text);
        for (const k of ['stack', 'columns', 'table', 'body']) if (k in n) walk(n[k]);
      }
    };
    walk(doc.content);
    return out;
  }

  const FORBIDDEN = [
    'Book entries', 'made ', 'paid in', 'Date paid', 'Who and what for', 'Category', 'Invoice', 'Result', 'No entries',
    'All months', 'Page ', 'Counting with', 'payments marked', 'every expense', 'no expenses', 'Paid work', 'Uncategorised',
    '(changed)', 'Custom', 'Not counted', 'Follows its', 'taken from', 'PayPal fees', 'hold characters',
    // English months spelled otherwise in German.
    'January', 'February', 'March', 'May', 'June', 'July', 'October', 'December',
  ];
  // A stored starter name, as a whole phrase.
  const STORED = [...STARTERS, 'private', ...INCOME];

  const STORED_RE = STORED.map((word) => [word, new RegExp(`(^|[^\\p{L}])${word}($|[^\\p{L}])`, 'u')] as const);

  // Every finding, gathered and asserted once: one expect per text and word
  // made this scan take minutes.
  function scan(doc: Json) {
    // The typed value is excluded by name: "Fees for the gallery".
    const texts = textsOf(doc).map((t) => t.replace('Fees for the gallery', ''));
    const found: string[] = [];
    for (const t of texts) {
      for (const word of FORBIDDEN) if (t.includes(word)) found.push(`"${word}" in: ${t}`);
      for (const [word, re] of STORED_RE) if (re.test(t)) found.push(`stored "${word}" in: ${t}`);
      if (/€\d/.test(t)) found.push(`an amount written "€1" in: ${t}`);
      if (/\d{4}-\d{2}-\d{2}/.test(t)) found.push(`an ISO day in: ${t}`);
    }
    expect(found).toEqual([]);
    return texts;
  }

  const build = (selection: Json, over: Json = {}) =>
    bookPdfFromState({ selection, presets: PRESETS, categories: CATEGORIES, months: MONTHS, madeOn: '2026-12-21', uncategorised: 2, withInvoice: true, now: NOW, ...over });

  test('every selection, every month: German only', () => {
    // The scan finds what it looks for: an English title, a stored name, an
    // ISO day and "€1" each fail it.
    const planted = (text: string) => ({ info: { title: 'Einträge' }, footer: () => ({ text: 'Seite 1 von 3' }), content: [{ text }] });
    for (const text of ['Book entries · Work only', 'Kategorie travel', 'am 2026-07-01', 'Summe €12,00']) expect(() => scan(planted(text)), text).toThrow();
    expect(() => scan(planted('Gezählt mit Nur Arbeit'))).not.toThrow();
    const everything = workOnly({ preset: 'gone', changed: true, income: INCOME, expense_all: false, expense: [...STARTERS, 'Reisekosten', 'Privat', 'Fees for the gallery'] });
    for (const selection of [workOnly(), workOnly({ changed: true }), workOnly({ preset: 'p1' }), everything]) {
      const { doc } = build(selection);
      scan(doc);
      scan(build(selection, { monthKey: '2026-07', months: MONTHS.filter((m) => m.key === '2026-07') }).doc);
    }
  });

  // system_3 #12411-B2 (#14379): the fee rows the tab builds, in two months
  // and from both providers, print no English either.
  test('with fee rows from both providers: German only', () => {
    const fees = feeRowsByMonth([
      { source: 'paypal', paid_on: '2026-10-10T00:00:00Z', fee_cents: -349 },
      { source: 'paypal', paid_on: '2026-10-11T00:00:00Z', fee_cents: -120 },
      { source: 'n26', paid_on: '2026-10-12T00:00:00Z', fee_cents: 150 },
      { source: 'paypal', paid_on: '2026-01-07T00:00:00Z', fee_cents: -90 },
    ]);
    const months = MONTHS.map((m) => (fees.has(m.key) ? { ...m, rows: [...m.rows, ...fees.get(m.key)!] } : m));
    expect(months.flatMap((m) => m.rows).filter((r: Json) => r.type === 'fee')).toHaveLength(3);
    for (const selection of [workOnly(), workOnly({ changed: true })]) {
      const texts = scan(build(selection, { months }).doc);
      expect(texts.some((t) => t.includes('PayPal-Gebühren'))).toBe(true);
      expect(texts.some((t) => t.includes('N26-Gebühren'))).toBe(true);
      scan(build(selection, { monthKey: '2026-01', months: months.filter((m) => m.key === '2026-01') }).doc);
    }
  });

  test('the German words are there, and zir names keep theirs', () => {
    const { doc, fileName } = build(workOnly());
    const texts = scan(doc);
    const all = texts.join('\n');
    for (const word of [
      ...Object.values(FILE_WORDS.heads), 'Einnahmen', 'Ausgaben gesamt', 'Ergebnis', 'Keine Einträge', 'Alle Monate dieser Datei',
      'Bezahlte Arbeit', 'Geschenk', 'Darlehen', 'Erstattung erhalten', 'Sonstige Einnahmen', 'Ohne Kategorie',
      'Material und Zubehör', 'Studiomiete und Energie', 'Versicherungen und Beiträge', 'Werbung', 'Bürobedarf und Porto',
      'Telefon und Internet', 'Beratung', 'Fortbildung', 'Sonstige Ausgaben',
      'Januar 2026', 'Februar 2026', 'März 2026', 'Mai 2026', 'Juni 2026', 'Juli 2026', 'Oktober 2026', 'Dezember 2026',
      '1.234,56 €', '−45,00 €', '100,00 USD', '20.12.2026', 'Nicht gezählt: nicht in Euro',
    ]) {
      expect(all, word).toContain(word);
    }
    expect(doc.footer(1, 3).text).toBe('Seite 1 von 3');
    expect(doc.info.title).toBe('Einträge · Nur Arbeit (vorgegeben) · alle Monate · erstellt am 21.12.2026');
    expect(fileName).toBe('Eintraege-nur-arbeit-vorgegeben-2026-01-05-0907.pdf');

    // December: the starter "travel" and zirs "Reisekosten", one cell each.
    const december = doc.content.find((n: Json) => n.table && n.table.body[0][0].columns[0].text === 'Dezember 2026');
    const categoryCells = december.table.body.slice(2).map((row: Json[]) => row[2].text);
    expect(categoryCells).toEqual(['Reisekosten (vorgegeben)', 'Reisekosten', 'Fees for the gallery']);
    // May: Private and zir "Privat".
    const may = doc.content.find((n: Json) => n.table && n.table.body[0][0].columns[0].text === 'Mai 2026');
    expect(may.table.body.slice(2).map((row: Json[]) => row[2].text)).toEqual(['Privat (vorgegeben)', 'Privat']);

    // Zir "Privat" counts under Work only; the app's Private does not.
    expect(doc.content[1].text).toBe(
      'Gezählt mit Nur Arbeit (vorgegeben): bei den Einnahmen Zahlungen der Kategorie Bezahlte Arbeit, bei den Ausgaben alle Kategorien außer Privat (vorgegeben). Nicht enthalten: 1 Eintrag in anderer Währung (USD). 2 Zahlungen sind noch ohne Kategorie und werden nicht gezählt.',
    );
  });

  test('a preset of zirs named "Nur-Arbeit" marks the built-in too', () => {
    const { doc, fileName } = bookPdfFromState({
      selection: workOnly(), presets: [WORK_ONLY, { id: 'p2', name: 'Nur-Arbeit', builtin: false }], categories: [], months: [], madeOn: '2026-12-21', now: NOW,
    });
    expect(doc.info.title).toBe('Einträge · Nur Arbeit (vorgegeben) · alle Monate · erstellt am 21.12.2026');
    expect(fileName).toBe('Eintraege-nur-arbeit-vorgegeben-2026-01-05-0907.pdf');
    // Without one, the built-in has its plain name.
    expect(bookPdfFromState({ selection: workOnly(), presets: [WORK_ONLY], categories: [], months: [], madeOn: '2026-12-21', now: NOW }).doc.info.title).toBe(
      'Einträge · Nur Arbeit · alle Monate · erstellt am 21.12.2026',
    );
  });
});

test.describe('#12415 the file name', () => {
  const presets = [
    WORK_ONLY,
    { id: 'p7', name: 'Büro Köln & Straße', builtin: false },
    { id: 'p9', name: '!!!', builtin: false },
  ];
  const name = (selection: Json, monthKey = '', list: Json[] = presets) => bookPdfFileName({ selection, presets: list, monthKey, now: NOW });

  test('each selection and one month', () => {
    expect(name(workOnly())).toBe('Eintraege-nur-arbeit-2026-01-05-0907.pdf');
    expect(name(workOnly({ changed: true }))).toBe('Eintraege-nur-arbeit-geaendert-2026-01-05-0907.pdf');
    expect(name(workOnly({ preset: 'p7' }))).toBe('Eintraege-buero-koeln-strasse-2026-01-05-0907.pdf');
    expect(name(workOnly({ preset: 'p1' }), '', [...presets, { id: 'p1', name: 'Nur Arbeit', builtin: false }])).toBe('Eintraege-nur-arbeit-2026-01-05-0907.pdf');
    expect(name(workOnly(), '', [...presets, { id: 'p1', name: 'Nur Arbeit', builtin: false }])).toBe('Eintraege-nur-arbeit-vorgegeben-2026-01-05-0907.pdf');
    // A deleted preset is no preset.
    expect(name(workOnly({ preset: 'gone' }))).toBe('Eintraege-eigene-auswahl-2026-01-05-0907.pdf');
    expect(name(workOnly({ preset: 'gone', changed: true }))).toBe('Eintraege-eigene-auswahl-2026-01-05-0907.pdf');
    // A name that leaves no slug takes its id.
    expect(name(workOnly({ preset: 'p9' }))).toBe('Eintraege-auswahl-p9-2026-01-05-0907.pdf');
    expect(name(workOnly(), '2026-07')).toBe('Eintraege-nur-arbeit-monat-2026-07-2026-01-05-0907.pdf');
    expect(name(workOnly({ preset: 'p7', changed: true }), '2025-12')).toBe('Eintraege-buero-koeln-strasse-geaendert-monat-2025-12-2026-01-05-0907.pdf');
  });
});

// system_3 #12411-B2 (#14379), ruling 6 in design c77047's German: the fee rows
// the tab builds are printed last in their month, and every total includes
// them. The rows here are built as the tab builds them (bookFees.js).
test.describe('#14379 the fee rows in the file', () => {
  let id = 0;
  const payment = (paid_on: string, gross: number, fee: number, source = 'paypal') => ({ id: ++id, source, paid_on: `${paid_on}T00:00:00Z`, gross_cents: gross, fee_cents: fee });
  const inRow = (p: Json, who: string) => ({ id: p.id, type: 'in', direction: 'in', category: 'paid_work', paid_on: p.paid_on, who, what: '', amount_cents: p.gross_cents, currency: 'EUR', counted: true });
  const outRow = (paid_on: string, cents: number) => ({ id: ++id, type: 'out', direction: 'out', category: 'materials and supplies', paid_on: `${paid_on}T00:00:00Z`, who: 'Papier', what: '', amount_cents: cents, currency: 'EUR', counted: true });
  // A month as the tab hands it on: its dated rows, newest first, then its
  // fee rows.
  const monthOf = (key: string, payments: Json[], dated: Json[]) => {
    const fees = feeRowsByMonth(payments).get(key) || [];
    return { key, rows: [...dated, ...fees] };
  };
  // Case D of the epic's table: three PayPal payments in October, two with
  // a fee, and one expense of €30.00.
  const caseD = () => {
    const a = payment('2026-10-03', 12000, -239);
    const b = payment('2026-10-20', 4000, -230);
    const c = payment('2026-10-21', 1000, 0);
    return monthOf('2026-10', [a, b, c], [inRow(c, 'Kunde C'), inRow(b, 'Kunde B'), outRow('2026-10-09', 3000), inRow(a, 'Kunde A')]);
  };
  // The built-ins only, so no word of the app's takes "(vorgegeben)".
  const BUILT_INS = [...STARTERS.map((name) => ({ name, builtin: true })), { name: 'private', builtin: true }];
  const build = (months: Json[], over: Json = {}) =>
    bookPdfFromState({ selection: workOnly(), presets: [WORK_ONLY], categories: BUILT_INS, months, madeOn: '2026-10-28', withInvoice: true, now: NOW, ...over }).doc;
  const tables = (doc: Json) => (doc.content as Json[]).filter((n) => n.table);
  const cellText = (c: Json) => (Array.isArray(c.text) ? c.text.map((t: any) => (typeof t === 'string' ? t : t.text)).join('') : c.text);
  const rowsOf = (table: Json) => table.table.body.slice(2).map((r: Json[]) => r.map(cellText));
  const totalsOf = (table: Json) => table.table.body[0][0].columns[1].text;

  test('case D: the fee row stands last in October, in German, and the totals include it', () => {
    const doc = build([caseD()]);
    const [oct] = tables(doc);
    const rows = rowsOf(oct);
    expect(rows).toHaveLength(5);
    expect(rows[4]).toEqual(['Okt. 2026', 'PayPal-Gebühren · aus 2 Zahlungen', 'Folgt den Zahlungen', '', '', '−4,69 €']);
    // The provider's word in body ink, the count muted (c77047).
    const desc = oct.table.body[6][1].text;
    expect(desc[0]).toBe('PayPal-Gebühren');
    expect(desc[1]).toEqual({ text: ' · aus 2 Zahlungen', style: 'muted' });
    expect(totalsOf(oct)).toBe('Einnahmen 170,00 €    Ausgaben gesamt −34,69 €    Ergebnis 135,31 €');
    // The fee sentence is second in the counting line.
    expect(doc.content[1].text).toBe('Gezählt mit Nur Arbeit: bei den Einnahmen Zahlungen der Kategorie Bezahlte Arbeit, bei den Ausgaben alle Kategorien außer Privat. Die Gebühren, die von diesen Zahlungen einbehalten wurden, zählen zu den Ausgaben.');
  });

  test('one payment: "aus 1 Zahlung" and "Folgt der Zahlung"; N26 after PayPal', () => {
    const a = payment('2026-10-03', 12000, -349);
    const n = payment('2026-10-05', 5000, 150, 'n26');
    const doc = build([monthOf('2026-10', [a, n], [inRow(n, 'Kunde N'), inRow(a, 'Kunde A')])]);
    const rows = rowsOf(tables(doc)[0]);
    expect(rows.slice(2)).toEqual([
      ['Okt. 2026', 'PayPal-Gebühren · aus 1 Zahlung', 'Folgt der Zahlung', '', '', '−3,49 €'],
      ['Okt. 2026', 'N26-Gebühren · aus 1 Zahlung', 'Folgt der Zahlung', '', '', '−1,50 €'],
    ]);
    expect(totalsOf(tables(doc)[0])).toBe('Einnahmen 170,00 €    Ausgaben gesamt −4,99 €    Ergebnis 165,01 €');
  });

  test('every month of the year in its short German form', () => {
    const want = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'];
    const months = want.map((_, i) => {
      const key = `2026-${String(i + 1).padStart(2, '0')}`;
      const p = payment(`${key}-15`, 1000, -100);
      return monthOf(key, [p], [inRow(p, 'Kunde')]);
    }).reverse();
    const got = tables(build(months)).map((t: Json) => rowsOf(t)[1][0]).reverse();
    expect(got).toEqual(want.map((m) => `${m} 2026`));
  });

  test('"All months of this file" includes the fees of every month', () => {
    const nov = payment('2026-11-04', 5000, -200);
    const doc = build([monthOf('2026-11', [nov], [inRow(nov, 'Kunde N')]), caseD()]);
    const total = (doc.content as Json[]).find((n) => n.stack && n.stack.some((s: Json) => s.columns))!;
    const line = total.stack.find((s: Json) => s.columns).columns[1].text;
    expect(line).toBe('Einnahmen 220,00 €    Ausgaben gesamt −36,69 €    Ergebnis 183,31 €');
  });

  test('a category of zirs with the same name: "PayPal-Gebühren (aus Zahlungen)"', () => {
    for (const name of ['PayPal-Gebühren', 'paypal-gebühren ']) {
      const doc = build([caseD()], { categories: [...BUILT_INS, { name, builtin: false, removed_at: '2026-09-01T00:00:00Z' }] });
      expect(rowsOf(tables(doc)[0])[4][1]).toBe('PayPal-Gebühren (aus Zahlungen) · aus 2 Zahlungen');
    }
    // A starter never clashes.
    expect(rowsOf(tables(build([caseD()]))[0])[4][1]).toBe('PayPal-Gebühren · aus 2 Zahlungen');
  });

  test('the sentence only when a month of the file has a fee row; a one-month file without one has none', () => {
    const nov = payment('2026-11-04', 5000, 0);
    const novMonth = monthOf('2026-11', [nov], [inRow(nov, 'Kunde N')]);
    const sentence = 'Die Gebühren, die von diesen Zahlungen einbehalten wurden';
    expect(build([novMonth, caseD()]).content[1].text).toContain(sentence);
    expect(build([novMonth], { monthKey: '2026-11' }).content[1].text).not.toContain(sentence);
    expect(build([caseD()], { monthKey: '2026-10' }).content[1].text).toContain(sentence);
    // Before the not-counted and Uncategorised lines.
    const usd = { ...inRow(payment('2026-10-07', 2000, 0), 'Kunde U'), currency: 'USD', counted: false };
    const oct = caseD();
    const line = build([{ ...oct, rows: [usd, ...oct.rows] }], { uncategorised: 2 }).content[1].text;
    expect(line.indexOf(sentence)).toBeGreaterThan(line.indexOf('außer Privat.'));
    expect(line.indexOf(sentence)).toBeLessThan(line.indexOf('Nicht enthalten'));
    expect(line.indexOf('Nicht enthalten')).toBeLessThan(line.indexOf('2 Zahlungen sind noch ohne Kategorie'));
  });

  test('a guard: a book with no fee has no fee row and no sentence', () => {
    const a = payment('2026-10-03', 12000, 0);
    const doc = build([monthOf('2026-10', [a], [inRow(a, 'Kunde A')])]);
    expect(JSON.stringify(doc.content)).not.toContain('Gebühren');
  });
});
