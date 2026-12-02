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
