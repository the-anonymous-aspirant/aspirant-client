import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * system_3 #12299 (§3.138 Decision 5, D9): `--feedback-error` is a mark colour,
 * never a text ink. Every refusal line in the Invoices app takes the shared
 * `.refusal` class (src/style.css), whose ink resolves from its ground; each
 * site is measured where it renders, in both themes, by the spec that shows it
 * (helpers/refusalInk.ts). This guard keeps a new rule from painting text in
 * the mark red again. A border or a fill in it stays a mark and is allowed.
 */
const DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/components/invoicing');

test('no Invoices component paints text in the mark red', () => {
  const offenders: string[] = [];
  for (const file of readdirSync(DIR).filter((f) => f.endsWith('.vue'))) {
    readFileSync(join(DIR, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/(^|[\s;{])color:\s*var\(--feedback-error\)/.test(line)) offenders.push(`${file}:${i + 1}`);
      });
  }
  expect(offenders, 'use class="refusal" for a refusal line').toEqual([]);
});
