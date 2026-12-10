// API calls for the Invoices app (system_3 #8367). The server is the
// authority for every rule — who may see the data (its owner + Admin), which
// payments may be invoiced, the invoice number and the issue date — so these
// wrappers only move data; they never decide.

import axios from 'axios';
import { formatBerlinDay, writtenBerlinDay } from './days.js';
import { fileNameFor, wireOf } from './exportFormat.js';

const base = '/api/invoicing';

export const getProfile = () => axios.get(`${base}/profile`).then((r) => r.data);
export const saveProfile = (profile) => axios.put(`${base}/profile`, profile).then((r) => r.data);

// The issuer's logo (system_3 #9858). The server normalizes the upload
// (PNG or JPEG in, a trimmed and scaled PNG out) and prints it top right on
// every invoice issued while it is set; issued invoices keep their own.
export const logoUrl = () => `${base}/profile/logo`;
export const getLogoBlob = () => axios.get(logoUrl(), { responseType: 'blob' }).then((r) => r.data);
export function uploadLogo(file) {
  const form = new FormData();
  form.append('logo', file);
  return axios.put(logoUrl(), form).then((r) => r.data.logo);
}
export const deleteLogo = () => axios.delete(logoUrl());

export const listClients = () => axios.get(`${base}/clients`).then((r) => r.data.clients || []);
export const createClient = (client) => axios.post(`${base}/clients`, client).then((r) => r.data.client);
export const updateClient = (id, client) => axios.put(`${base}/clients/${id}`, client).then((r) => r.data.client);
// Refused with 409 client_in_use while anything names the client (system_3 #12307).
export const deleteClient = (id) => axios.delete(`${base}/clients/${id}`).then((r) => r.data);

// The server reads a CSV or an .xlsx by its bytes (system_3 #9862-A1). It
// stores the payments, and returns the file's outgoing payments unstored as
// expense candidates (system_3 #10425) for the owner to review.
export function importPayPalCSV(file, dateOrder) {
  const form = new FormData();
  form.append('file', file);
  if (dateOrder) form.append('date_order', dateOrder);
  return axios
    .post(`${base}/payments/import`, form)
    .then((r) => ({
      summary: r.data.summary,
      expenseCandidates: r.data.expense_candidates || [],
      // The file's refunds and reversals of a payment, as the import stored
      // them (system_3 #12350, ruling 5): one line each for a row whose
      // payment is in the book, with what the Book counts of it, and the
      // counts of rows that found no payment or are already an expense.
      paypalRows: paypalRowsOf(r.data.paypal_rows),
    }));
}

function paypalRowsOf(answer) {
  const a = answer || {};
  return { lines: a.lines || [], unmatched: a.unmatched || 0, asExpense: a.as_expense || 0 };
}

// The owner's stored PayPal refunds and reversals, each with the id of the
// payment it follows now, or null (system_3 #12350).
export const listPayPalRows = () => axios.get(`${base}/paypal-rows`).then((r) => r.data.rows || []);

// The outgoing PayPal payments the owner ticked, each with zir category:
// stored as work expenses, { confirmed, duplicates } (system_3 #10425).
export const confirmPayPalExpenses = (rows) =>
  axios.post(`${base}/expenses/import-paypal/confirm`, { rows }).then((r) => r.data.summary);

// N26 import: PDFs (system_3 #9760, server #9812) and N26's own CSV export
// (system_3 #10534/#10543), sniffed by content server-side, through the same
// button. Two steps, unlike the PayPal CSV: parse stores nothing and returns
// candidate rows per file; the owner confirms or skips each row, and only the
// confirmed rows are posted back to be stored (source "n26", uncategorised,
// deduped by transaction id).
export function parseN26PDFs(files) {
  const form = new FormData();
  for (const file of files) form.append('files', file);
  return axios.post(`${base}/payments/import-n26/parse`, form).then((r) => r.data.files || []);
}
export const confirmN26Rows = (rows) =>
  axios.post(`${base}/payments/import-n26/confirm`, { rows }).then((r) => r.data.summary);

// A statement's outgoing rows come back as each file's `expense_candidates`
// (system_3 #10417), never among the payment candidates. The ones the owner
// ticks are posted here, each with zir chosen category (empty means
// "other"), and stored as work expenses: { confirmed, duplicates }.
export const confirmN26Expenses = (rows) =>
  axios.post(`${base}/expenses/import-n26/confirm`, { rows }).then((r) => r.data.summary);

// Payers of unlinked incoming payments, grouped one row per sender, and the
// counts of payments left out by rule (system_3 #10548, §3.142 Decision 5):
// { payers: [...], left_out: { paypal_to_n26, other_category, no_name } }.
export const listPayerCandidates = () =>
  axios.get(`${base}/payers/candidates`).then((r) => ({ payers: r.data.payers || [], leftOut: r.data.left_out || {} }));
// All or nothing: each row is { payment_ids, client_id } or
// { payment_ids, new_client_name }; returns { clients_added, payments_linked }.
export const addPayers = (payers) => axios.post(`${base}/payers`, { payers }).then((r) => r.data);
// The one confirmation of a payers save, on either surface it is reached
// from (§3.142 Decision 5; design_agent c65575 point 5, §3.49).
export function payersSavedLine({ clients_added: added = 0, payments_linked: linked = 0 }) {
  return `Client book: added ${added} client${added === 1 ? '' : 's'}, linked ${linked} payment${linked === 1 ? '' : 's'}.`;
}

// The server's limit per parse request (maxN26FilesPerRequest).
export const N26_MAX_FILES = 10;

export const N26_KIND_LABELS = {
  n26_transfer_confirmation: 'Transfer confirmation',
  n26_account_statement: 'Account statement',
  n26_csv_export: 'CSV export',
};

// Why a file could not be read, short enough to follow its name in the
// summary line ("statement-oct.pdf (not an N26 document)"). The server's own
// message is the fallback for a code this list does not know.
export const N26_FILE_ERROR_LABELS = {
  too_large: 'larger than 5 MB',
  // The code name predates the CSV export (it still means "did not sniff as
  // either accepted format"); the label is kept in sync with the server's
  // own widened message (aspirant-server invoicing_n26.go, system_3 #10543).
  not_a_pdf: 'neither a PDF nor an N26 CSV export',
  extract_failed: 'its text could not be read',
  not_n26_document: 'not an N26 document',
  parse_failed: 'an N26 document with a missing or unreadable field',
  // The CSV's header row matched no known language table (system_3 #10543);
  // never guessed by column position (design_agent c65204 on #10534).
  csv_headers_unrecognised: 'column names not recognised',
  empty_file: 'empty',
};
// `fileError` is the parse response's per-file `{ code, message }`: the
// server's own prose, never an axios error.
export const n26FileErrorReason = (fileError) =>
  N26_FILE_ERROR_LABELS[fileError && fileError.code] || (fileError && fileError.message) || 'unreadable';

export const listPayments = () => axios.get(`${base}/payments`).then((r) => r.data.payments || []);

// Work expenses and their categories (system_3 #10414-A/#10424). An expense
// is never invoiced, so it has no draft path. Deleting one goes through
// remove, then delete for good (below; system_3 #10647).
export const listExpenses = () => axios.get(`${base}/expenses`).then((r) => r.data.expenses || []);
export const createManualExpense = (expense) =>
  axios.post(`${base}/expenses/manual`, expense).then((r) => r.data.expense);
// An expense's own notes on it (server #10555-A1): a hand-entered one may
// change more, an imported one only its category and note.
export const patchExpense = (id, patch) => axios.patch(`${base}/expenses/${id}`, patch).then((r) => r.data.expense);
// Remove many rows of one table in one all-or-nothing request (§3.143
// Decisions 4 and 6, server #10555-A2). Removed rows leave the lists, the
// Book and the CSV until restored. The server refuses a payment on an issued
// invoice, and then removes nothing.
export const removePayments = (ids) => axios.post(`${base}/payments/remove`, { ids }).then((r) => r.data);
export const removeExpenses = (ids) => axios.post(`${base}/expenses/remove`, { ids }).then((r) => r.data);

// One receipt per work expense (system_3 #10602/#10603), the same shape as
// the profile logo: a PUT replaces whatever is there, GET serves the stored
// bytes (as an attachment, per security review c65885 point 4 -- preview it
// through a blob: URL, never by pointing a tag at this URL directly), DELETE
// removes it. 404 means none is attached yet, not an error to surface.
export const expenseReceiptUrl = (expenseId) => `${base}/expenses/${expenseId}/receipt`;
export const getExpenseReceiptBlob = (expenseId) =>
  axios.get(expenseReceiptUrl(expenseId), { responseType: 'blob' }).then((r) => ({ blob: r.data, contentType: r.headers['content-type'] }));
export function uploadExpenseReceipt(expenseId, file) {
  const form = new FormData();
  form.append('receipt', file);
  return axios.put(expenseReceiptUrl(expenseId), form).then((r) => r.data.receipt);
}
export const deleteExpenseReceipt = (expenseId) => axios.delete(expenseReceiptUrl(expenseId));
// Seeded with ten starter types on first touch; the owner can add zir own on
// top (operator's own ask, #10424).
export const listExpenseCategories = () =>
  axios.get(`${base}/expense-categories`).then((r) => r.data.categories || []);
// A category ze added can be removed and restored (§3.161 Decision 4, server
// system_3 #11579). Removing keeps it on every expense that has it; it is
// only no longer offered for a new choice. Each answers the category as it
// now stands, `removed_at` set or null. The starters and Private are refused
// (`builtin_category`). A new category is added by an expense's own Save,
// with `create_category: true` beside its `category`.
export const removeExpenseCategory = (id) =>
  axios.post(`${base}/expense-categories/${id}/remove`).then((r) => r.data.category);
export const restoreExpenseCategory = (id) =>
  axios.post(`${base}/expense-categories/${id}/restore`).then((r) => r.data.category);
export const patchPayment = (id, patch) => axios.patch(`${base}/payments/${id}`, patch).then((r) => r.data.payment);
// A payment entered by hand (#8409): always incoming paid work, audited.
// Returns { payment, client }: `client` is present only when `new_client_name`
// added a payer to the book in the same transaction (system_3 #10539, design
// §3.142 Decision 3), so the caller can say so.
export const createManualPayment = (payment) =>
  axios.post(`${base}/payments/manual`, payment).then((r) => r.data);
// The removed view (§3.143 Decision 6, server #10555-A2): removed rows, kept
// out of everything that counts until ze restores them or deletes them for
// good. Restore and purge take {ids} and are all or nothing per call.
export const listRemovedPayments = () =>
  axios.get(`${base}/payments`, { params: { removed: true } }).then((r) => r.data.payments || []);
export const listRemovedExpenses = () =>
  axios.get(`${base}/expenses`, { params: { removed: true } }).then((r) => r.data.expenses || []);
export const rowAction = (kind, action, ids) => axios.post(`${base}/${kind}/${action}`, { ids }).then((r) => r.data);
// Remove keeps the row, out of everything that counts, until ze restores it
// or deletes it for good (§3.143 Decision 6, server #10555-A2). The server
// refuses a payment on an issued invoice.
export const removePayment = (id) => axios.post(`${base}/payments/${id}/remove`).then((r) => r.data);
export const removeExpense = (id) => axios.post(`${base}/expenses/${id}/remove`).then((r) => r.data);

// How a hand-entered payment was received, in the invoice's German wording.
export const METHOD_LABELS = {
  bank_transfer: 'Banküberweisung (Bank transfer)',
  paypal: 'PayPal',
  stripe: 'Stripe',
  cash: 'Bar (Cash)',
  other: 'Sonstige (Other)',
};

// Where an imported payment came from (`source` on an `entry != 'manual'`
// row). Mirrors the server's invoicingPaymentSourceN26 / ...PayPal constants
// (invoicing_payments.go, invoicing_n26.go).
export const SOURCE_LABELS = {
  n26: 'N26',
  paypal: 'PayPal',
};

// The server's error envelope is { error: { code, message } }; fall back to
// a generic line so a network failure still reads as a sentence. A refusal
// also names its field and the figures its sentence prints (system_3
// #12300); refusalOf (refusals.js) turns these into the line.
export function errorOf(err) {
  const data = (err && err.response && err.response.data) || {};
  const envelope = (data && data.error) || {};
  return {
    status: err && err.response ? err.response.status : 0,
    code: envelope.code || '',
    message: envelope.message || 'The server could not be reached. Try again.',
    field: envelope.field || '',
    limit: envelope.limit || 0,
    lines: envelope.lines || 0,
    item: envelope.item || 0,
    width: envelope.width || 0,
    height: envelope.height || 0,
    line: envelope.line || 0,
    value: envelope.value || '',
    // client_exists names the client already in the book.
    clientName: (data && data.client && data.client.name) || '',
    // ... and carries it, so the form can offer it (system_3 #12360,
    // ruling 8): { id, name }, or null.
    client: data && data.client && data.client.id ? { id: data.client.id, name: data.client.name || '' } : null,
    // "Add payers" says which row it refused (aspirant-server #12360); -1
    // when the answer names none.
    row: data && Number.isInteger(data.row) ? data.row : -1,
    // Set by a failed import only when the server kept a copy (#10567).
    copyExpiresAt: data.copy_expires_at || '',
    // cannot_fit: the smallest readable size the server reached (#13292).
    smallestKb: (envelope.details && envelope.details.smallest_kb) || 0,
  };
}

// The row a hand entry looks like, when the create answered 409
// possible_duplicate (system_3 #12295, server PR 252): the payment or
// expense already in the book, or null for any other answer.
export function lookAlikeOf(err) {
  const data = (err && err.response && err.response.data) || {};
  if (!data.error || data.error.code !== 'possible_duplicate') return null;
  return data.payment || data.expense || null;
}

// A review row the server matched to a record ze removed, or deleted for
// good (server PR 196, §3.143 Decision 6). Both come with already_imported,
// so the row has no checkbox; this is the flag that says why. A removed row
// can be restored on Transactions; a deleted one is gone, and only counted.
export function priorFlag(row) {
  if (row.removed) return 'Removed earlier: restore it on Transactions';
  if (row.deleted_earlier) return 'Deleted earlier';
  return '';
}

// How many review rows carry each flag: { removed, deleted }.
export function countPrior(rows) {
  return rows.reduce(
    (n, row) => ({ removed: n.removed + (row.removed ? 1 : 0), deleted: n.deleted + (row.deleted_earlier ? 1 : 0) }),
    { removed: 0, deleted: 0 },
  );
}

// The sentence after a failed import file's message, only when the server
// kept a copy of it and says until when (design_agent c65231 on system_3
// #10536, #10567). The date is zir calendar day, written as every day on
// screen is (#12290). No date, no sentence: it never claims a copy that
// doesn't exist.
export function copyKeptSentence(copyExpiresAt) {
  const day = writtenBerlinDay(copyExpiresAt);
  // The clause on who can open it was the operator's yes (c66369 on system_3
  // #9656) to security's optional point (c66341), #10672.
  return day ? `A copy is kept until ${day} so this can be fixed; only the administrator can open it.` : '';
}

// Money arrives as integer cents; it is shown, never computed, here.
export function formatMoney(cents, currency = 'EUR') {
  const value = (cents || 0) / 100;
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(value);
  } catch {
    // A currency code Intl does not know (it came from an uploaded file)
    // must not take the whole table down (@security N7, c51503 on #8372).
    return `${value.toFixed(2)} ${currency}`;
  }
}

// The day helpers live in days.js, which a spec can load on its own
// (system_3 #12290); every panel keeps importing them from here.
export { MONTHS_SHORT, formatDay, formatBerlinDay, writtenDay, writtenBerlinDay } from './days.js';

// The month a moment falls in, in zir calendar (Berlin): "2026-07". The
// charts' current month, the one they call "so far", is this month, not the
// UTC one, which is still the previous month for the first hour or two of a
// month (system_3 #12269).
export function berlinMonthKey(when) {
  return formatBerlinDay(when).slice(0, 7);
}

// The "@name" a stored profile link shows as. The link itself is used as
// stored (the server only stores https://www.instagram.com/<name>/ or
// https://t.me/<name>, system_3 #10002); this is only its visible text.
export function socialHandle(url) {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean)[0];
    return seg ? `@${seg}` : url;
  } catch {
    return url;
  }
}

// Defence in depth (security, c62062 on #10003): a stored link is shown as a
// link only in the two shapes the server stores (aspirant-server #10002). A
// value in any other shape, from a server regression or a hand-edited row,
// is not rendered at all, so no other scheme can reach an href.
export function safeSocialUrl(kind, url) {
  const prefix = kind === 'instagram' ? 'https://www.instagram.com/' : 'https://t.me/';
  return typeof url === 'string' && url.startsWith(prefix) && url.length > prefix.length ? url : '';
}

// A client's email as a link to write to them (system_3 #12285; security,
// c81313 on that task): "mailto:" and the address, each side of its last "@"
// percent-encoded, so a "?", "&", "#" or "%" the address may legally hold
// can add no header, subject or body. No query is ever added. null, shown as
// plain text, for anything that is not one address: no "@", or nothing on
// one side of it, or a control character or whitespace anywhere (a mail app
// would decode an encoded line break back into its To: field). The safety
// is the encoding's; it does not lean on the server's check of the address.
const MAILTO_REFUSED = /[\u0000-\u0020\u007f]/;
export function mailtoHref(email) {
  if (typeof email !== 'string' || MAILTO_REFUSED.test(email)) return null;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return null;
  return `mailto:${encodeURIComponent(email.slice(0, at))}@${encodeURIComponent(email.slice(at + 1))}`;
}

// An IBAN as a statement prints it, in groups of four, so it can be checked
// against one (system_3 #12086). The server stores it without spaces and
// strips them again on save; "" stays "".
export function groupIban(iban) {
  const compact = String(iban || '').replace(/\s+/g, '').toUpperCase();
  return compact.replace(/(.{4})(?=.)/g, '$1 ');
}

export const CATEGORY_LABELS = {
  uncategorised: 'Uncategorised',
  paid_work: 'Paid work',
  gift: 'Gift',
  loan: 'Loan',
  refund: 'Refund',
  other: 'Other',
};

export const SKIP_REASON_LABELS = {
  not_completed: 'not completed',
  currency_conversion: 'currency conversion',
  hold_or_authorization: 'hold or authorisation',
  bank_topup: 'top-up from the bank',
  zero_or_negative_credit: 'zero or negative credit',
  fee: 'fee',
  outgoing: 'outgoing payment',
  memo: 'memo',
  missing_transaction_id: 'no transaction id',
  // system_3 #9862-A1, in the singular "3 × fee" grammar (design_agent c60951).
  reversal: 'reversal (a bounce or cancellation)',
  reversed: 'row a reversal cancelled',
};

// ---- Invoices (system_3 #8367-D1) ----------------------------------------
// The number and the issue date are never sent: the server assigns both when
// the invoice is issued (spec §4.6), and refuses a body that names them.

export const listInvoices = (params = {}) =>
  axios.get(`${base}/invoices`, { params }).then((r) => r.data.invoices || []);
export const getInvoice = (id) => axios.get(`${base}/invoices/${id}`).then((r) => r.data);
export const createDraft = (paymentIds) =>
  axios.post(`${base}/invoices`, { payment_ids: paymentIds }).then((r) => r.data);
// One draft per paid-work payment of a month ({ month: 'YYYY-MM' }) or of a
// list ({ payment_ids }) that no invoice covers yet (system_3 #11504). Answers
// `{ invoices: [detail], skipped: [{ payment_id, reason, invoice }] }`. It
// never issues: a draft takes its number only through issueInvoice.
export const generateInvoices = (body) => axios.post(`${base}/invoices/generate`, body).then((r) => r.data);
export const updateDraft = (id, patch) => axios.put(`${base}/invoices/${id}`, patch).then((r) => r.data);
export const deleteDraft = (id) => axios.delete(`${base}/invoices/${id}`);
export const issueInvoice = (id) => axios.post(`${base}/invoices/${id}/issue`).then((r) => r.data);
export const cancelInvoice = (id, reason) =>
  axios.post(`${base}/invoices/${id}/cancel`, { reason }).then((r) => r.data);
export const invoicePdfUrl = (id) => `${base}/invoices/${id}/pdf`;

// Decimal input → integer minor units without floating-point error:
// "19,99" / "19.99" → 1999. Returns null for anything that is not a plain
// non-negative decimal. Only the VAT rate reads through it now: every amount
// and quantity field reads through amounts.js (system_3 #12311).
function parseDecimal(raw, places) {
  const s = String(raw ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > places) return null;
  return Number(whole) * 10 ** places + Number(frac.padEnd(places, '0') || 0);
}
// The VAT rate is not an amount: "19" is 1900 basis points, it may be 0,
// and it keeps its own check and words (system_3 #12311 review point 6).
export const rateBpFromPercent = (raw) => parseDecimal(raw, 2);
export const percentFromBp = (bp) => decimalFromMinor(bp, 2);

// §33 UStDV: up to 250 € gross an invoice need not name the recipient's
// address (aspirant-server data_models.KleinbetragLimitCents; system_3 #9949).
export const KLEINBETRAG_LIMIT_CENTS = 25000;

// Minor units to a short decimal with a point: 1999 → "19.99", 2500 → "2.5".
// For print beside an en-GB money amount (an issued invoice's quantity) and
// for the VAT rate; never to refill an amount or quantity field (#12311).
export function decimalFromMinor(value, places) {
  const n = Number(value || 0);
  const whole = Math.floor(n / 10 ** places);
  const frac = String(n % 10 ** places).padStart(places, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

export const STATUS_LABELS = { draft: 'Draft', issued: 'Issued', cancelled: 'Cancelled' };

// What each status means, as the status badge's tooltip and the description
// a screen reader reads after its word (system_3 #12291). The design system's
// own legend is the console's ("archived / blocked / unknown"), which no
// invoice is. It does not repeat the status word, which is read first.
export const STATUS_TIPS = {
  draft: 'Not issued yet, can still be changed',
  issued: 'Numbered and final',
  cancelled: 'No longer valid, its number stays used',
};

// ---- Review and exports (system_3 #8367-D2) ------------------------------

export const getValidation = () => axios.get(`${base}/validation`).then((r) => r.data);
export const listAuditEvents = (entityType, entityId) =>
  axios
    .get(`${base}/audit-events`, { params: { entity_type: entityType, entity_id: entityId } })
    .then((r) => r.data.events || []);
export const allInvoicesCsvUrl = () => `${base}/export/invoices.csv`;
// Zir client list as Kunden.csv (system_3 #10012).
export const clientsCsvUrl = () => `${base}/export/clients.csv`;
// The Book tab's income-and-expenses bookkeeping grid (system_3 #10414-E).
// With a month ("YYYY-MM") the file holds that month alone (aspirant-server
// #11634); without one, the whole book.
export const bookReportCsvUrl = (month = '') =>
  `${base}/export/book-report.csv${month ? `?month=${encodeURIComponent(month)}` : ''}`;

// What the Book counts, and zir presets (§3.143 Decision 8, system_3
// #10555-A3). A counting is `{ income: [...], expense_all, expense: [...] }`;
// the selection adds `preset` (its id, "work_only" for the built-in, '' for
// none) and `changed`. Every call answers `{ selection, presets }`.
export const getBookSelection = () => axios.get(`${base}/book/selection`).then((r) => r.data);
export const putBookSelection = (selection) => axios.put(`${base}/book/selection`, selection).then((r) => r.data);
export const createBookPreset = (preset) => axios.post(`${base}/book/presets`, preset).then((r) => r.data);
export const updateBookPreset = (id, preset) => axios.put(`${base}/book/presets/${id}`, preset).then((r) => r.data);
export const deleteBookPreset = (id) => axios.delete(`${base}/book/presets/${id}`).then((r) => r.data);

// The filename the server named in a Content-Disposition header, or '' when
// it named none. RFC 5987's filename*=UTF-8''... wins over filename="...".
// A path separator never reaches the saved name.
export function filenameFromDisposition(header) {
  if (!header) return '';
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim()).replace(/[\\/]/g, '_');
    } catch {
      // A malformed escape: fall back to the plain parameter.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  const name = plain ? (plain[1] ?? plain[2] ?? '').trim() : '';
  return name.replace(/[\\/]/g, '_');
}

// 'Rechnungen.csv' -> 'Rechnungen-2026-11-06-1049.csv': the caller's name with
// the local time added, in the server's own format (system_3 #10056), for a
// response that names no file.
export function stampedFilename(filename, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? `${filename.slice(0, dot)}-${stamp}${filename.slice(dot)}` : `${filename}-${stamp}`;
}

// Fetch a file and hand it to the browser as a download. Going through axios
// (not a plain link) means a 409 from the export's own validation arrives as
// an error the page can show, instead of being saved as a file.
//
// The file is saved under the server's name, which carries the export time,
// so an older download and a newer one differ in the Downloads folder
// (system_3 #10057, from #9990 and #9964). `filename` is the fallback base
// when the server names none.
//
// `as` (system_3 #13293) is a picture choice, exportFormat.js's
// { format, size }: the fetched PDF is then sent to exportImage and its
// answer saved instead, under the PDF's name with the picture's extension.
export async function downloadBlob(url, filename, as = null) {
  let res;
  try {
    res = await axios.get(url, { responseType: 'blob' });
  } catch (err) {
    await jsonErrorBody(err);
    throw err;
  }
  const name = filenameFromDisposition(res.headers && res.headers['content-disposition']) || stampedFilename(filename);
  if (wireOf(as)) {
    saveBlob(await exportImage(res.data, as), fileNameFor(name, as));
    return;
  }
  saveBlob(res.data, name);
}

// With responseType 'blob' an error body arrives as a Blob too, so the
// server's {error:{code,message}} would be unreadable to errorOf. Parse it
// back into JSON so a refusal can say why (system_3 #9960).
async function jsonErrorBody(err) {
  const data = err && err.response && err.response.data;
  if (data && typeof data.text === 'function') {
    try {
      err.response.data = JSON.parse(await data.text());
    } catch {
      // Not JSON: leave it, and errorOf falls back to its generic message.
    }
  }
}

// Hand a blob to the browser as a download under `name`.
export function saveBlob(blob, name) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

// A PDF as a picture format at a size preset (system_3 #13293; the route is
// aspirant-server #13292): `as` is exportFormat.js's { format, size }. The
// answer is the file's blob. Nothing is stored on the server. A refusal
// (cannot_fit with details.smallest_kb, busy, unreadable_pdf, too_many_pages)
// arrives readable to errorOf.
export const exportImageUrl = () => `${base}/export/image`;
export async function exportImage(pdfBlob, as) {
  const wire = wireOf(as);
  const form = new FormData();
  form.append('file', new Blob([pdfBlob], { type: 'application/pdf' }), 'export.pdf');
  form.append('format', wire.format);
  form.append('max_kb', wire.max_kb);
  try {
    const res = await axios.post(exportImageUrl(), form, { responseType: 'blob' });
    return res.data;
  } catch (err) {
    await jsonErrorBody(err);
    throw err;
  }
}
export const invoicesZipUrl = () => `${base}/export/invoices.zip`;
// Several issued invoices' stored PDFs as one file (system_3 #9959/#9960). The
// server orders the pages by invoice number, whatever order the ids come in,
// and refuses a draft, cancelled or unknown id with a 422 naming it.
export const invoicesMergedPdfUrl = (ids) => `${base}/export/invoices-merged.pdf?ids=${ids.join(',')}`;
