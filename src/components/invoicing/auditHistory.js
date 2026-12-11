// A row's audit events as History lines, newest first (§3.143 Decision 5,
// system_3 #10694): "12 Nov 2026 · Category: Uncategorised → Paid work".
// An edit's details carry only the fields it changed, as {before, after}
// (aspirant-server invoicing_edit.go); other actions are named. Every value
// is rendered as text by the caller.
import { CATEGORY_LABELS, METHOD_LABELS, formatMoney, writtenBerlinDay, writtenDay } from './api.js';
import { clientLabels, labelOf } from './clientLabels.js';

const FIELD_LABELS = {
  paid_on: 'Date',
  gross_cents: 'Amount',
  amount_cents: 'Amount',
  method: 'Method',
  reference: 'Reference',
  sender_name: 'Paid by',
  payee: 'Paid to',
  note: 'What it was for',
  category: 'Category',
  client_id: 'Client',
};

// The server's action names (aspirant-server handlers' invoicingAction*).
const ACTION_LABELS = {
  create_manual: 'Entered by hand',
  create: 'Created',
  import: 'Imported',
  categorise: 'Category or client changed',
  edit: 'Edited',
  remove: 'Removed',
  restore: 'Restored',
  delete: 'Deleted',
};

// "12 Nov 2026": the day it happened in zir calendar (Berlin), written as
// every day on screen is (system_3 #12290). It was the browser's own zone
// and month names ("Sept" in current Chromium).
export function historyDay(iso) {
  return writtenBerlinDay(iso);
}

// An expense's categories are zir own names (system_3 #10424) and read as
// given; the income labels map only a payment's fixed keys, where `other` is
// the income "Other" (system_3 #10744).
function valueText(key, value, clients, entityType, labels) {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'category') return entityType === 'expense' ? String(value) : CATEGORY_LABELS[value] || String(value);
  if (key === 'method') return METHOD_LABELS[value] || String(value);
  if (key === 'gross_cents' || key === 'amount_cents') return formatMoney(Number(value));
  if (key === 'paid_on') return writtenDay(value);
  if (key === 'client_id') {
    // The link to a client of the book is live: today's label (system_3
    // #12393 ruling 3, M23), so a change between two namesakes says which.
    const c = clients.find((x) => x.id === value);
    return c ? labelOf(c, labels) : `client ${value}`;
  }
  return String(value);
}

function parseDetails(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw || '{}') || {};
  } catch {
    return {};
  }
}

// One line per event: the day, then what changed or what was done.
export function historyLines(events, clients = [], entityType = 'payment') {
  const labels = clientLabels(clients);
  return [...events]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id))
    .map((e) => {
      const d = parseDetails(e.details);
      const after = d.after && typeof d.after === 'object' ? d.after : null;
      const before = d.before && typeof d.before === 'object' ? d.before : {};
      let what;
      if (after && Object.keys(after).length) {
        what = Object.keys(after)
          .map((k) => `${FIELD_LABELS[k] || k}: ${valueText(k, before[k], clients, entityType, labels)} → ${valueText(k, after[k], clients, entityType, labels)}`)
          .join(', ');
      } else {
        const a = String(e.action || '');
        what = ACTION_LABELS[a] || (a ? a.charAt(0).toUpperCase() + a.slice(1) : 'Changed');
      }
      return { id: e.id, text: `${historyDay(e.created_at)} · ${what}` };
    });
}

// A client's History (system_3 #12325 ruling 2; what a line may show is
// security's answer to ruling 3, c87799). The server records a client whole,
// before and after, less its IBAN, with `iban_changed` beside it
// (aspirant-server invoicing_client_audit.go). Only the name is written as
// values ("Name: Mara Esempio → Mara Esempio-Rossi"): it is printed on every
// invoice issued under it. Every other field is named, never shown: its old
// and new values are compared to tell whether it changed, and nothing else is
// done with them, so no value of theirs reaches the page. Several in one
// change make one line: "Postal address, phone changed".
const CLIENT_NAMED_FIELDS = [
  ['address', 'Postal address', 'postal address'],
  ['email', 'Email', 'email'],
  ['paypal_email', 'PayPal email', 'PayPal email'],
  ['phone', 'Phone', 'phone'],
  ['notes', 'Notes', 'notes'],
  ['instagram_url', 'Instagram', 'Instagram'],
  ['telegram_url', 'Telegram', 'Telegram'],
];

const textOf = (v) => (v === null || v === undefined ? '' : String(v));

function clientChange(before, after, ibanChanged) {
  const parts = [];
  if (textOf(before.name) !== textOf(after.name)) parts.push(`Name: ${textOf(before.name) || '—'} → ${textOf(after.name) || '—'}`);
  const named = CLIENT_NAMED_FIELDS.filter(([k]) => textOf(before[k]) !== textOf(after[k]));
  const labels = named.map(([, first, inner], i) => (i === 0 ? first : inner));
  if (ibanChanged === true) labels.push('IBAN');
  if (labels.length) parts.push(`${labels.join(', ')} changed`);
  return parts.length ? parts.join('; ') : 'Saved with no change';
}

export function clientHistoryLines(events) {
  return [...events]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id))
    .map((e) => {
      const d = parseDetails(e.details);
      const isObj = (v) => v && typeof v === 'object';
      let what;
      if (isObj(d.before) && isObj(d.after)) what = clientChange(d.before, d.after, d.iban_changed);
      else {
        const a = String(e.action || '');
        what = ACTION_LABELS[a] || (a ? a.charAt(0).toUpperCase() + a.slice(1) : 'Changed');
      }
      return { id: e.id, text: `${historyDay(e.created_at)} · ${what}` };
    });
}
