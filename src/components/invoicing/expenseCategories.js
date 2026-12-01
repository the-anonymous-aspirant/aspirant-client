// Zir expense categories as the lists and the expense dialog use them
// (design_conventions §3.161, system_3 #11580). The server lists every
// category ze has, removed ones too (`removed_at` set, server #11579), and
// marks the ten starters and Private `builtin`.

import { collator } from './listGroups.js';

export const isRemoved = (category) => !!(category && category.removed_at);

const fold = (name) => String(name || '').toLocaleLowerCase();

// The category with this name ignoring case, as the server and the select's
// add row compare names; undefined when ze has none.
export const findCategory = (categories, name) => categories.find((c) => fold(c.name) === fold(name));

// One order for every list of expense categories (system_3 #12288, review
// point 5): alphabetical by the German collation the Clients tab uses, with
// Private last (§3.143 Decision 8). "Other" stays in the alphabet.
const isPrivateName = (name) => fold(name) === 'private';
export const inCategoryOrder = (names) => [...names].sort((a, b) => isPrivateName(a) - isPrivateName(b) || collator.compare(a, b));

// The names offered for a new choice: live categories only (§3.161
// Decision 5), in that one order.
export const liveNames = (categories) => inCategoryOrder(categories.filter((c) => !isRemoved(c)).map((c) => c.name));

// How a category's name is shown (system_3 #12288, review point 4): a
// starter, seeded lowercase, and Private take a capital first letter, as the
// income categories have; a name ze typed keeps zir spelling. Display only:
// the stored name stays the value everywhere (the server matches it
// exactly). Before the list is read, the mirror below decides (c77170).
// A mirror of aspirant-server's IsBuiltinExpenseCategory
// (server/data_models/invoicing_expenses.go): the ten starters of
// DefaultExpenseCategories and Private, spelled exactly as the server stores
// them. The match is exact, as the server's is, not findCategory's folded
// one. The ten are fixed because they carry the report's mapping (c63823),
// so a starter shows with its capital from the first paint, before any list
// is read (design_agent c77170 on system_3 #12288). A spec pins the eleven.
export const BUILTIN_CATEGORY_NAMES = Object.freeze([
  'materials and supplies',
  'studio rent and energy',
  'insurance and fees',
  'advertising',
  'travel',
  'office and postage',
  'phone and internet',
  'advice',
  'training',
  'other',
  'private',
]);

// Display only: the stored name stays the value everywhere a name is sent
// or matched. Once the list has been read, its `builtin` decides; a
// disagreement can only come from a server change not mirrored here, and
// then the list is right.
export function categoryDisplay(name, categories) {
  if (!name) return name;
  const read = categories && categories.length > 0;
  const c = read ? findCategory(categories, name) : null;
  const builtin = read ? !!(c && c.builtin) : BUILTIN_CATEGORY_NAMES.includes(name);
  if (!builtin) return name;
  return name.charAt(0).toLocaleUpperCase('de') + name.slice(1);
}

// A select's options over stored names: the value as stored, the label as
// shown.
export const categoryOptions = (names, categories) => names.map((n) => ({ value: n, label: categoryDisplay(n, categories) }));

// A select's options: the live names, plus the select's own stored value at
// the end when it is not among them (a removed category, or one the list does
// not hold yet), so the select always shows what is stored (§3.69).
export function namesWithOwn(categories, own) {
  const names = liveNames(categories);
  if (own && !names.includes(own)) names.push(own);
  return names;
}

// The categories the Book's "Change what counts" and the Transactions filter
// list: live ones, plus a removed one while any expense still has it
// (§3.161 Decision 5).
export function stillListed(categories, expenses) {
  const used = new Set(expenses.map((e) => e.category));
  return categories.filter((c) => !isRemoved(c) || used.has(c.name));
}

const HINT = 'To add a category, type its name in the list.';

// What shows under the expense dialog's Category field: one action when it
// can act, and one muted line (§3.161 Decisions 3 and 4). It depends only on
// the field, the category the expense is saved with, zir list, a name added
// in this dialog and a remove just made, so it reads the same after the
// dialog is closed and reopened.
//   field       the field's value
//   saved       the category the expense is saved with ('' on a new expense)
//   added       a name chosen from the add row in this dialog, until it is
//               saved or dropped ('' when none)
//   justRemoved a category removed from this dialog while the expense is not
//               saved with it; the field returned to `saved` and the action
//               offers it back until the field changes ('' when none)
// Returns { action: { kind, name, label, aria } | null, line }, and isNew
// when Save adds the field's name as a new category (system_3 #12284).
export function categoryState({ field, saved, categories, added, justRemoved }) {
  if (justRemoved) {
    return {
      action: { kind: 'restore', name: justRemoved, label: `Restore “${justRemoved}”`, aria: `Restore “${justRemoved}” to your categories` },
      line: `Removed “${justRemoved}” from your categories.`,
    };
  }
  const category = findCategory(categories, field);
  if (added && field === added) {
    if (isRemoved(category)) return { action: null, line: 'You removed this category. Save restores it.' };
    return { action: null, line: 'New category. Save adds it to your categories.', isNew: true };
  }
  if (!category || category.builtin) return { action: null, line: HINT };
  const name = category.name;
  if (isRemoved(category)) {
    return {
      action: { kind: 'restore', name, label: 'Restore to your categories', aria: `Restore “${name}” to your categories` },
      line: name === saved ? 'Removed from your categories. This expense keeps it until you choose another.' : HINT,
    };
  }
  return {
    action: { kind: 'remove', name, label: 'Remove from your categories', aria: `Remove “${name}” from your categories` },
    line: HINT,
  };
}

// Zir list with one category as the server now has it (after a Remove or a
// Restore), in place, so every select on the page follows without a reload.
export const withCategory = (categories, updated) => categories.map((c) => (c.id === updated.id ? updated : c));
