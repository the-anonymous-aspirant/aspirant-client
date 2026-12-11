import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addedOrdinal, clientLabels, labelOf, namesakeGroups, readAlike, readAlikeForm } from '../../src/components/invoicing/clientLabels.js';

/** A namesake's label (system_3 #12393-B1, rulings 1 and 2): two clients of
 *  one book whose names read alike are each written with a second fact in
 *  round brackets, taken from the first of rows a to g that serves the whole
 *  group. Node only: no page is opened. Every name is invented; each
 *  expected label is copied from the spec's own table. */

type Client = { id: number; name: string; address?: string; email?: string; paypal_email?: string; phone?: string; created_at?: string };

// One table, two copies. aspirant-server holds the other at
// server/handlers/testdata/name_read_alike_pairs.json. Change both together.
const PAIRS: Array<{ a: string; b: string; state: 'alike' | 'different'; why: string }> = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'name_read_alike_pairs.json'), 'utf8'),
);

const T = (id: number, name: string, over: Partial<Client> = {}): Client => ({
  id, name, address: '', email: '', paypal_email: '', phone: '', created_at: '2026-03-12T10:00:00Z', ...over,
});

const written = (book: Client[]) => {
  const labels = clientLabels(book);
  return book.map((c) => labelOf(c, labels));
};

test.describe('#12393 read alike', () => {
  test('every pair of the shared table has its state, both ways round', () => {
    expect(PAIRS.length).toBe(34);
    for (const p of PAIRS) {
      const alike = p.state === 'alike';
      expect(readAlike(p.a, p.b), `${JSON.stringify(p.a)} / ${JSON.stringify(p.b)}: ${p.why}`).toBe(alike);
      expect(readAlike(p.b, p.a), `${JSON.stringify(p.b)} / ${JSON.stringify(p.a)}: ${p.why}`).toBe(alike);
    }
  });

  test('the form drops hidden characters, folds the marks and keeps capitals', () => {
    expect(readAlikeForm('  O’Neil​\tSmith–Jones ')).toBe("O'Neil Smith-Jones");
    expect(readAlikeForm('﻿Mara\u0085 Esempio')).toBe('Mara Esempio');
    expect(readAlike('Mara Esempio', 'mara esempio')).toBe(false);
    expect(readAlike('', '')).toBe(false);
  });
});

test.describe('#12393 ruling 2: each example book gives its labels', () => {
  const BOOKS: Array<[string, Client[], string[]]> = [
    ['one has an address and an email, one has nothing',
      [T(1, 'Mara Esempio', { address: 'Hauptstraße 5\n10115 Berlin', email: 'm@post.example' }), T(2, 'Mara Esempio')],
      ['Mara Esempio (Hauptstraße 5)', 'Mara Esempio (no postal address)']],
    ['both at one address, two emails',
      [T(1, 'Mara Esempio', { address: 'X 1', email: 'mara.sr@post.example' }), T(2, 'Mara Esempio', { address: 'X 1', email: 'mara.jr@post.example' })],
      ['Mara Esempio (mara.sr@post.example)', 'Mara Esempio (mara.jr@post.example)']],
    ['one street name in two towns',
      [T(1, 'Mara Esempio', { address: 'Hauptstraße 5\n10115 Berlin' }), T(2, 'Mara Esempio', { address: 'Hauptstraße 5\n20095 Hamburg' })],
      ['Mara Esempio (Hauptstraße 5, 10115 Berlin)', 'Mara Esempio (Hauptstraße 5, 20095 Hamburg)']],
    ['nothing filled in, added on two days',
      [T(1, 'Mara Esempio', { created_at: '2026-03-12T10:00:00Z' }), T(2, 'Mara Esempio', { created_at: '2026-11-24T10:00:00Z' })],
      ['Mara Esempio (added 2026-03-12)', 'Mara Esempio (added 2026-11-24)']],
    ['nothing filled in, added at 22:30Z and 23:30Z on 2026-01-10 (the Berlin day)',
      [T(1, 'Mara Esempio', { created_at: '2026-01-10T22:30:00Z' }), T(2, 'Mara Esempio', { created_at: '2026-01-10T23:30:00Z' })],
      ['Mara Esempio (added 2026-01-10)', 'Mara Esempio (added 2026-01-11)']],
    ['added on one day; the older one, stored with two spaces, sorts second in the book',
      [T(2, 'Mara Esempio'), T(1, 'Mara  Esempio')],
      ['Mara Esempio (added second)', 'Mara  Esempio (added first)']],
    ['three: one address only, two emails only',
      [T(1, 'Mara Esempio', { address: 'Y 2' }), T(2, 'Mara Esempio', { email: 'mara.one@post.example' }), T(3, 'Mara Esempio', { email: 'mara.two@post.example' })],
      ['Mara Esempio (no email)', 'Mara Esempio (mara.one@post.example)', 'Mara Esempio (mara.two@post.example)']],
    ['emails that differ only in capitals, one phone',
      [T(1, 'Mara Esempio', { email: 'A@post.example', phone: '+49 30 1234567' }), T(2, 'Mara Esempio', { email: 'a@post.example' })],
      ['Mara Esempio (+49 30 1234567)', 'Mara Esempio (no phone)']],
    ['one address is the text "no postal address" and has an email; the other has nothing',
      [T(1, 'Mara Esempio', { address: 'no postal address', email: 'a@post.example' }), T(2, 'Mara Esempio')],
      ['Mara Esempio (a@post.example)', 'Mara Esempio (no email)']],
    ['two namesakes, one at "Köln" with a phone, and a client named "Mara Esempio (Köln)"',
      [T(1, 'Mara Esempio', { address: 'Köln', phone: '+49 221 1' }), T(2, 'Mara Esempio'), T(3, 'Mara Esempio (Köln)')],
      ['Mara Esempio (+49 221 1)', 'Mara Esempio (no phone)', 'Mara Esempio (Köln)']],
    ['"O\'Neil" with an email and "O’Neil" with none',
      [T(1, "O'Neil", { email: 'a@post.example' }), T(2, 'O’Neil')],
      ["O'Neil (a@post.example)", 'O’Neil (no email)']],
    ["both at \"Rue de l'Église 5\", typed with ' and with ’; one has an email",
      [T(1, 'Mara Esempio', { address: "Rue de l'Église 5", email: 'a@post.example' }), T(2, 'Mara Esempio', { address: 'Rue de l’Église 5' })],
      ['Mara Esempio (a@post.example)', 'Mara Esempio (no email)']],
    ['"Mara Esempio" twice and "mara esempio" once',
      [T(1, 'Mara Esempio', { email: 'x@post.example' }), T(2, 'Mara Esempio'), T(3, 'mara esempio')],
      ['Mara Esempio (x@post.example)', 'Mara Esempio (no email)', 'mara esempio']],
  ];
  for (const [what, book, labels] of BOOKS) {
    test(what, () => {
      expect(written(book)).toEqual(labels);
    });
  }
});

test.describe('#12393 ruling 2: row g and the books with no namesakes', () => {
  test('added first to ninth, then the number with its usual ending', () => {
    expect([1, 2, 9, 10, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(addedOrdinal)).toEqual(
      ['first', 'second', 'ninth', '10th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '112th'],
    );
  });

  test('row g goes by id across a group of eleven, not by the book order', () => {
    const book = Array.from({ length: 11 }, (_, i) => T(11 - i, 'Mara Esempio'));
    expect(written(book)[0]).toBe('Mara Esempio (added 11th)');
    expect(written(book)[10]).toBe('Mara Esempio (added first)');
  });

  test('a book with no namesakes gives no label, and a client is written by its name', () => {
    const book = [T(1, 'Mara Esempio', { address: 'Hauptstraße 5' }), T(2, 'Luca Beispiel'), T(3, 'Mara Esempio (Köln)')];
    expect(namesakeGroups(book)).toEqual([]);
    expect(clientLabels(book).size).toBe(0);
    expect(written(book)).toEqual(['Mara Esempio', 'Luca Beispiel', 'Mara Esempio (Köln)']);
  });

  test('a label that would read like a name falls through to the next row, and no two clients are written alike', () => {
    const book = [
      T(1, 'Mara Esempio', { address: 'Köln' }), T(2, 'Mara Esempio', { address: 'Bonn' }), T(3, 'Mara Esempio (Köln)'),
      T(4, 'Mara Esempio (Köln)', { email: 'k@post.example' }),
    ];
    const out = written(book).map((s) => readAlikeForm(s).toLowerCase());
    expect(new Set(out).size).toBe(out.length);
  });
});
