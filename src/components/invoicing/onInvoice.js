// A payment on a draft or on an issued invoice keeps its category: the
// server refuses the change (payment_on_draft, payment_on_issued_invoice), so
// no control offers it (system_3 #12317; §3.173 Decision 13). A cancelled
// invoice frees its payments. A payment read without its `invoice` falls back
// to the server's own flag for an issued one.
export function onInvoice(payment) {
  if (!payment) return false;
  const inv = payment.invoice;
  if (inv) return inv.status === 'draft' || inv.status === 'issued';
  return Boolean(payment.on_issued_invoice);
}

// The rule, said once where the rows are and under the Edit dialog's
// Category, as §3.173 Decision 13 words it. It names only what the app
// offers: "take it off its draft" came with the draft's "Take off" (system_3
// #13641, design ack c86333 on #12317).
export const ON_INVOICE_CATEGORY_RULE = 'A payment on an invoice keeps its category. To change it, take it off its draft or delete the draft; an issued invoice has to be cancelled.';
