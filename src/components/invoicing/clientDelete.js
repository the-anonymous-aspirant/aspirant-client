// Deleting a client (system_3 #12307). A client that a payment, an invoice
// or an expense names cannot be deleted; the list says so before any press,
// from the counts the server sends with each client (`references`), and the
// server refuses the delete with the same counts (409 client_in_use).

// What the armed Delete also does (design spec S1). The copy never promises
// erasure: the client's earlier history rows stay (security c84083, (A)).
// Only the IBAN is cleared on delete; the PayPal email stays in those rows,
// so the line names the IBAN alone (system_3 #13379, design c84379).
export const DELETE_EFFECT =
  'It cannot be restored. Its IBAN goes with it; its other details stay in its history.';

// The line a deleted client leaves where its row stood, in #12301's place.
export const deletedText = (name) =>
  `Deleted from your client book: ${name}. The change is kept in its history.`;

// The counts of what names a client; zeros when the server sent none.
export function referencesOf(client) {
  const r = (client && client.references) || {};
  return { payments: r.payments || 0, invoices: r.invoices || 0, expenses: r.expenses || 0 };
}

export const inUse = (refs) => refs.payments + refs.invoices + refs.expenses > 0;

// "Cannot be deleted: 3 payments and 2 invoices name this client." Only the
// kinds that name the client, in the server's words and order
// (aspirant-server handlers/invoicing_clients_delete.go, clientInUseMessage).
function countsSentence(refs) {
  const parts = [];
  let one = false;
  for (const [n, noun] of [
    [refs.payments, 'payment'],
    [refs.invoices, 'invoice'],
    [refs.expenses, 'expense'],
  ]) {
    if (!n) continue;
    if (n === 1) one = true;
    parts.push(n === 1 ? `1 ${noun}` : `${n} ${noun}s`);
  }
  const verb = parts.length === 1 && one ? 'names' : 'name';
  const list =
    parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `Cannot be deleted: ${list} ${verb} this client.`;
}

// The way out is named only where a screen offers it (design c84205, D2):
// a payment's Client field moves it, so the line names that when only
// payments name the client. No screen moves an invoice or an expense. A
// removed payment counts and cannot be edited until it is restored, and the
// counts do not tell removed ones apart, so that sentence always follows.
export function inUseText(refs) {
  const head = countsSentence(refs);
  if (refs.payments > 0 && refs.invoices === 0 && refs.expenses === 0) {
    return `${head} Move them to another client first: Edit a payment, then Client. Restore a removed payment first, or delete it for good.`;
  }
  return head;
}
