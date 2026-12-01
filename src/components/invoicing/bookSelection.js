// What the Book counts (§3.143 Decisions 7 and 8, system_3 #10555-D1). One
// predicate for the Book's rows and for Transactions' "Not in the Book" flag,
// so the two never disagree. The server applies the same rule to the
// bookkeeping CSV (aspirant-server `invoicing_book_report.go`).

import { inCategoryOrder } from './expenseCategories.js';

export const WORK_ONLY = 'work_only';
export const PRIVATE_CATEGORY = 'private';

// Money in, in the order the "Change what counts" group lists it.
export const INCOME_ORDER = ['paid_work', 'gift', 'loan', 'refund', 'other', 'uncategorised'];

export const isPrivate = (category) => String(category || '').toLowerCase() === PRIVATE_CATEGORY;

// An incoming payment counts when its category is ticked; an expense when
// every expense counts or its category is ticked. Private never counts, and
// a withdrawal (an outgoing payment) is not income.
export function countsInBook(selection, { direction, category, kind }) {
  if (!selection) return true;
  if (direction === 'in') return kind === 'incoming' && selection.income.includes(category);
  if (isPrivate(category)) return false;
  return selection.expense_all || selection.expense.includes(category);
}

// The expense categories that may count: zirs, without Private.
export const countableExpenseNames = (categories) => categories.map((c) => c.name).filter((n) => !isPrivate(n));

// The name the selection reads by: its preset's, "(changed)" when the ticks
// differ from it, or "Custom" when its preset was deleted.
export function selectionName(selection, presets) {
  const preset = presets.find((p) => p.id === selection.preset);
  if (!preset) return 'Custom';
  return selection.changed ? `${preset.name} (changed)` : preset.name;
}

// What the Book does with a category Save is about to add (system_3 #12284,
// §3.143 Decision 7, D2). `book` is { selection, presets } as the server
// sent it, or null when it could not be read. Returns:
//   null   the selection is unread: the dialog says nothing about the Book,
//          neither that it counts the category nor that it does not;
//   { counts: true }  the selection counts every expense (untouched Work
//          only), so the new category counts too;
//   { counts: false, name, afterSave }  the selection is a list, which
//          counts only the categories ticked in it. `name` is how the line
//          names it ("Quarterly", "Quarterly, changed", "Custom");
//          `afterSave` is what a tick does, and how long it lasts.
export function newCategoryInBook(book) {
  if (!book || !book.selection) return null;
  const { selection, presets = [] } = book;
  if (selection.expense_all) return { counts: true };
  const preset = presets.find((p) => p.id === selection.preset);
  let name = 'Custom';
  if (preset) name = selection.changed ? `${preset.name}, changed` : preset.name;
  // A preset of zir own can be updated to keep the tick; choosing it again
  // drops it. Work only cannot be updated, and choosing it again counts
  // every expense anyway; a Custom selection has no preset to choose.
  const keep = preset && !preset.builtin ? ' To keep it, update the preset.' : '';
  return { counts: false, name, afterSave: `Counted while the Book's selection stays as it is.${keep}` };
}

// "a", "a or b", "a, b or c".
function orList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

// "a", "a and b", "a, b and c".
function andList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function paymentsPart(selection, incomeLabels) {
  const income = INCOME_ORDER.filter((c) => selection.income.includes(c)).map((c) => incomeLabels[c] || c);
  return income.length ? `payments marked ${orList(income)}` : 'no payments';
}

// The expenses half, in the one category order and shown through `label`
// (system_3 #12288). `categories` is the names of zir listed expense
// categories, Private among them, or null while they are unread or their read
// failed: then the ticked ones are listed by name, as the Book PDF always
// lists them (system_3 #12283, after review 1 and 2). Read, the tab counts
// instead of listing once more than three are ticked, and names what is left
// out when that is three or fewer: "11 of your 12 expense categories (all but
// Private)". A ticked name no longer listed still counts toward the 12, so
// the count is never larger than its whole.
function expensesPart(selection, categories, label) {
  if (selection.expense_all) return 'every expense except Private';
  const ticked = inCategoryOrder(selection.expense);
  if (!ticked.length) return 'no expenses';
  if (!categories || ticked.length <= 3) return `expenses marked ${orList(ticked.map(label))}`;
  const all = new Set([...categories, ...ticked]);
  const left = inCategoryOrder([...all].filter((n) => !ticked.includes(n)));
  if (!left.length) return `all ${all.size} of your expense categories`;
  const count = `${ticked.length} of your ${all.size} expense categories`;
  return left.length <= 3 ? `${count} (all but ${andList(left.map(label))})` : count;
}

// "Counting with Work only: payments marked Paid work, and every expense
// except Private." The labels are the ones the row's category reads by, and
// expenseLabel shows an expense category as the rows do (system_3 #12288).
// Without `categories` it is the list form, which the Book PDF carries: on
// paper there are no ticks to read (§3.159 Decision 2).
export function countingSentence(selection, presets, incomeLabels, categories = null, expenseLabel = (n) => n) {
  return `Counting with ${selectionName(selection, presets)}: ${paymentsPart(selection, incomeLabels)}, and ${expensesPart(selection, categories, expenseLabel)}.`;
}

// Nothing is ticked: no payment and no expense category counts.
export const nothingTicked = (selection) => !!selection && !selection.income.length && !selection.expense_all && !selection.expense.length;
