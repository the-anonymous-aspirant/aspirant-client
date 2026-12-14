<template>
  <!-- Every exit asks first when something is unsent (system_3 #11632). -->
  <!-- "Enter payment by hand" opens in the date, its first field; "Edit
       payment" opens on its panel, to read first (system_3 #12303 ruling 1). -->
  <AspModal :open="open" :title="title" :initial-focus="editing ? null : '[data-test=manual-date]'" size="md" @update:open="onOpenChange">
    <form class="manual-form" data-test="manual-form" novalidate :inert="unsentAsking || undefined" @submit.prevent="save">
      <template v-if="!editing">
        <p class="manual-form__lead">
          Enter a payment you received. It is saved as paid work. To invoice it, select it in the list and use Create invoice.
        </p>
      </template>
      <template v-else>
        <!-- §3.143 Decision 5: an issued invoice never changes, so neither may
             its payment; a draft keeps what it was made with. -->
        <p v-if="issued" class="manual-form__lock" data-test="edit-issued-line">
          On issued invoice {{ invoiceNumber }}. Cancel that invoice to change or remove this payment.
        </p>
        <p v-else-if="draft" class="manual-form__lead" data-test="edit-draft-line">
          On draft invoice {{ draftLabel }}. The draft keeps the amount and description it was made with: change them there too.
        </p>
        <!-- What the bank recorded, as text: nothing can make it editable
             (§3.22). A hand-entered payment on an issued invoice reads the
             same way, because nothing on it can change either. -->
        <template v-if="imported || issued">
          <p v-if="imported && !issued" class="manual-form__lead" data-test="edit-imported-lead">
            These details came from {{ sourceName }} and can't be changed. If they were read wrong, remove this payment and enter it by hand.<template v-if="followers.length">{{ ' ' }}<span data-test="edit-imported-rows-lead">Delete the removed payment for good first, then give the new entry PayPal's transaction id as its reference and import the PayPal file again, so its refund or reversal follows it.</span></template>
          </p>
          <dl class="facts" data-test="edit-facts">
            <div><dt>Date received</dt><dd>{{ writtenDay(payment.paid_on) }}</dd></div>
            <div><dt>Amount</dt><dd>{{ formatMoney(payment.gross_cents, payment.currency) }}</dd></div>
            <!-- Its refunds and reversals, then what it kept (system_3
                 #12350 ruling 7). -->
            <div v-for="r in followerFacts" :key="r.key" data-test="edit-row-fact"><dt>{{ r.label }}</dt><dd>{{ r.text }}</dd></div>
            <div v-if="followers.length" data-test="edit-kept"><dt>Kept</dt><dd>{{ kept }}</dd></div>
            <!-- What the provider took, as a positive amount, whichever sign
                 the file stored it with (system_3 #12411 ruling 6). -->
            <div v-if="payment.fee_cents" data-test="edit-fee"><dt>Fee</dt><dd>{{ formatMoney(Math.abs(payment.fee_cents), payment.currency) }}</dd></div>
            <div v-if="payment.sender_name"><dt>{{ imported ? `Paid by (${payerFrom})` : 'Paid by' }}</dt><dd>{{ payment.sender_name }}</dd></div>
            <div v-if="payment.sender_email"><dt>Email</dt><dd>{{ payment.sender_email }}</dd></div>
            <div v-if="!imported"><dt>Method</dt><dd>{{ methodLabel }}</dd></div>
            <div v-if="payment.reference"><dt>Reference</dt><dd>{{ payment.reference }}</dd></div>
            <div><dt>Source</dt><dd>{{ sourceName }}</dd></div>
            <div v-if="issued"><dt>Category</dt><dd>{{ categoryLabel }}</dd></div>
            <div v-if="issued && clientName"><dt>Client</dt><dd>{{ clientName }}</dd></div>
            <div v-if="issued && payment.note"><dt>What it was for</dt><dd>{{ payment.note }}</dd></div>
          </dl>
          <!-- The same rule as a draft's, under the Category it read
               (system_3 #12317 review point 2). -->
          <p v-if="issued" class="manual-form__hint" data-test="edit-category-rule">{{ categoryRule }}</p>
        </template>
      </template>

      <template v-if="!editing || (!imported && !issued)">
        <div class="manual-form__pair manual-form__pair--top">
          <!-- Its refusal is the field's error: under the input, outside the
               label, and named by it (system_3 #12298, #12811). -->
          <AspDateInput type="date"
            ref="paid_on"
            v-model="form.paid_on"
            label="Date received"
            :max="today"
            :error="fieldErrors.paid_on"
            data-test="manual-date"
          />
          <AspInput ref="amount" v-model="form.amount" label="Amount (€)" inputmode="decimal" placeholder="350,00" :error="fieldErrors.amount" data-test="manual-amount" />
        </div>
        <!-- A hand-entered payment's refunds and reversals, under the row
             that holds its date and amount (system_3 #12350 ruling 7). -->
        <dl v-if="editing && followers.length" class="facts" data-test="edit-rows">
          <div v-for="r in followerFacts" :key="r.key" data-test="edit-row-fact"><dt>{{ r.label }}</dt><dd>{{ r.text }}</dd></div>
          <div data-test="edit-kept"><dt>Kept</dt><dd>{{ kept }}</dd></div>
        </dl>
        <!-- While a row follows it by its PayPal reference, the method and the
             reference stay (ruling 1); the server refuses a change too. -->
        <template v-if="methodFixed">
          <dl class="facts" data-test="edit-method-fixed">
            <div><dt>Method</dt><dd>{{ methodLabel }}</dd></div>
            <div><dt>Reference</dt><dd>{{ payment.reference }}</dd></div>
          </dl>
          <p class="manual-form__hint" data-test="edit-method-fixed-line">A refund or reversal follows this payment by its PayPal reference, so the method and reference stay.</p>
        </template>
        <div v-else class="manual-form__pair manual-form__pair--method">
          <div class="full-select">
            <AspSelect v-model="form.method" :options="methodOptions" label="Method" data-test="manual-method" />
          </div>
          <AspInput
            ref="reference"
            v-model="form.reference"
            label="Reference (optional)"
            :label-hint="hints.reference"
            :error="fieldErrors.reference"
            data-test="manual-reference"
          />
        </div>
        <!-- §3.142 Decision 2: one "Paid by" field replaces the Client select
             and the "Payer (optional)" field, both naming the person who paid.
             Optional: left empty, the payment is saved with no client, like an
             imported one. No maxlength: it would cut a paste without a word;
             the server's refusal, printed at the field, is the limit (system_3
             #12304 ruling 2, §3.134 Decision 3). -->
        <SuggestField
          ref="sender_name"
          :model-value="form.sender_name"
          label="Paid by"
          placeholder="Choose or type a name"
          :options="payerOptions"
          data-test="manual-payer"
          @update:model-value="onPayerInput"
          @pick="onPayerPick"
        >
          <!-- Decision 3: before Save, the field says what Save will do, in
               both modes (§3.143 Decision 5; design_agent c66539 on system_3
               #10694): the PATCH takes new_client_name as create does
               (server #10696). A refusal is said above the choice line,
               whose buttons are what it asks for (system_3 #12298 review
               point 1). -->
          <p v-if="fieldErrors.sender_name" class="manual-form__error refusal" role="alert" data-test="manual-payer-error">{{ fieldErrors.sender_name }}</p>
          <!-- Not drawn beside a refusal of the name itself: Save will not
               add or match a name it refuses (system_3 #13288 ruling 1). The
               choice refusal keeps it, since its buttons are the choice the
               refusal asks for (ruling 3). Back at the next edit of the name. -->
          <PayerBookLine
            v-if="payerBookLineShown"
            :match="payerMatch"
            :name="form.sender_name"
            test-prefix="manual-payer"
            :as-new="resolvedAsNew"
            :refused="refusedClient"
            :labels="clientLabelMap"
            @use="useClient"
            @add-new="resolveAsNew"
          />
        </SuggestField>
        <!-- A new name is added to zir client book with this payment, so
             what ze knows about that client can be typed here once (system_3
             #11507, Design ack c71154). Shown only while Save will add a
             client; both are optional. No maxlength: the server's refusal is
             the limit and the typed text stays in the field (D13). -->
        <template v-if="addsNewClient || keepsUnsentClientDetails">
          <AspTextarea
            ref="new_client_address"
            v-model="newClient.address"
            label="Address (optional)"
            :rows="2"
            :error="fieldErrors.new_client_address"
            data-test="manual-new-client-address"
          />
          <AspInput
            ref="new_client_email"
            v-model="newClient.email"
            type="email"
            label="Email (optional)"
            :error="fieldErrors.new_client_email"
            data-test="manual-new-client-email"
          />
          <!-- system_3 #12360 ruling 8: what ze typed for a client that
               turned out to be in the book stays on screen, and is not sent. -->
          <p v-if="keepsUnsentClientDetails" class="manual-form__hint" data-test="manual-new-client-not-saved">
            {{ notSavedLine }}
          </p>
        </template>
      </template>

      <template v-if="editing && !issued">
        <!-- A payment on a draft keeps its category, so no select offers
             one: the Category is text, with the rule under it (system_3
             #12317 review point 2; §3.143 Decision 5 as amended). -->
        <div v-if="draft" class="category-text">
          <dl class="facts" data-test="edit-category-text">
            <div><dt>Category</dt><dd>{{ categoryLabel }}</dd></div>
          </dl>
          <p class="manual-form__hint" data-test="edit-category-rule">{{ categoryRule }}</p>
        </div>
        <div v-else class="full-select">
          <AspSelect
            v-model="form.category"
            :options="categoryOptions"
            label="Category"
            data-test="edit-category"
          />
        </div>
        <!-- An imported payment's payer is a bank fact; what ze can change is
             the client it belongs to. -->
        <div v-if="imported" class="full-select">
          <AspSelect v-model="form.client_id" searchable :options="clientOptions" label="Client" data-test="edit-client" />
        </div>
      </template>

      <!-- The invoice line's description: issuing refuses an empty one, but
           this dialog makes no draft, so leaving it blank loses nothing here
           (§3.142 Decision 1, D13). -->
      <LineDescriptionInput
        v-if="!issued"
        v-model="form.note"
        ref="note"
        label="What it was for (optional)"
        :label-hint="hints.whatFor"
        data-test="manual-note"
      />
      <p v-if="fieldErrors.note && !issued" class="manual-form__error refusal" role="alert" data-test="manual-note-error">{{ fieldErrors.note }}</p>

      <!-- §3.143 Decision 5: the correction is one tap away and never in the
           way (S4). Events come newest first. -->
      <details v-if="editing" class="history" data-test="edit-history">
        <summary class="fold-summary" data-test="edit-history-summary">History</summary>
        <p v-if="historyError" class="manual-form__hint" data-test="edit-history-error">{{ historyError }}</p>
        <ul v-else-if="history.length" class="history__list">
          <li v-for="line in history" :key="line.id" data-test="edit-history-line">{{ line.text }}</li>
        </ul>
        <p v-else class="manual-form__hint">{{ historyLoaded ? 'No changes recorded yet.' : 'Loading…' }}</p>
      </details>

    </form>
    <template #footer>
      <UnsentAsk v-if="unsentAsking" @keep="keepEditing" @discard="discardUnsent" />
      <!-- A refusal that names no field is said above the buttons
           (system_3 #12298 ruling 2). -->
      <ModalActions v-else :refusal="error" refusal-test="manual-error">
        <!-- A look-alike is asked about once, never refused (system_3 #12295):
             two payments of one amount on one day can both be real. It is the
             answer to the Save press, so it sits above the buttons as a
             refused Save does (#12298 ruling 2). "Open" goes to that payment,
             asking first when something is typed (§3.166). -->
        <template v-if="twin" #notice>
          <div class="manual-form__twin" role="status" data-test="manual-twin">
            <p class="manual-form__twin-line" data-test="manual-twin-line">{{ twinLine }}</p>
            <AspButton variant="secondary" size="sm" class="manual-form__twin-open" data-test="manual-twin-open" @click="openTwin">Open</AspButton>
          </div>
        </template>
        <!-- Remove arms first and says what else happens (§3.143 Decision 6).
             A payment on an issued invoice cannot be removed. -->
        <template v-if="editing && !issued" #destructive>
          <AspButton
            ref="removeButton"
            :variant="confirmingRemove ? 'destructive' : 'ghost'"
            :loading="removing"
            data-test="edit-remove"
            @click="remove"
          >
            {{ confirmingRemove ? 'Remove this payment' : 'Remove' }}
          </AspButton>
        </template>
        <!-- What else the armed Remove does: its own line above the buttons
             from 641px, under the armed button on a phone (system_3 #12305
             ruling 2; ModalActions' note slot). -->
        <template v-if="editing && !issued && confirmingRemove && (draft || followers.length)" #note>
          <p class="manual-form__hint remove-effect" role="status" data-test="edit-remove-effect"><template v-if="draft">It is also taken off draft {{ draftLabel }}. Restore puts it back.</template><template
            v-if="draft && followers.length"
          >{{ ' ' }}</template><span v-if="followers.length" data-test="edit-remove-rows">Its refunds and reversals go with it.</span></p>
        </template>
        <template v-if="issued">
          <AspButton variant="secondary" data-test="edit-close" @click="onOpenChange(false)">Close</AspButton>
        </template>
        <template v-else>
          <AspButton variant="secondary" :disabled="unsentBusy" data-test="manual-cancel" @click="onOpenChange(false)">Cancel</AspButton>
          <AspButton ref="saveButton" :loading="saving" data-test="manual-save" @click="save">
            {{ editing ? 'Save changes' : twin ? 'Save as a second payment' : 'Save payment' }}
          </AspButton>
        </template>
      </ModalActions>
    </template>
  </AspModal>
</template>

<script>
  import { AspButton, AspDateInput, AspInput, AspModal, AspSelect, AspTextarea } from '@aspirant/design-system';
  import LineDescriptionInput from './LineDescriptionInput.vue';
  import PayerBookLine from './PayerBookLine.vue';
  import SuggestField from './SuggestField.vue';
  import ModalActions from './ModalActions.vue';
  import UnsentAsk from './UnsentAsk.vue';
  import { unsentGuard } from './unsentGuard.js';
  import { FIELD_HINTS } from './fieldHints.js';
  import { fitsClient, matchPayer, nameContains, tidyName } from './payerMatch.js';
  import { historyLines } from './auditHistory.js';
  import { ArmedPress } from './armedPress.js';
  import { amountValue, readAmount, showAmount } from './amounts.js';
  import {
    CATEGORY_LABELS,
    METHOD_LABELS,
    SOURCE_LABELS,
    createManualPayment,
    errorOf,
    writtenDay,
    formatMoney,
    listAuditEvents,
    lookAlikeOf,
    patchPayment,
    removePayment,
  } from './api.js';
  import { latestRead } from './latestRead.js';
  import { clientLabels, labelOf } from './clientLabels.js';
  import { focusAfterRefusal } from './refusalFocus.js';
  import { ownEntry, refusalOf } from './refusals.js';
  import { ON_INVOICE_CATEGORY_RULE } from './onInvoice.js';
  import { ROW_LABELS, dialogRowText, keptText, sortRefundRows } from './refundRows.js';

  const noFieldErrors = () => ({ paid_on: '', amount: '', sender_name: '', reference: '', note: '', new_client_address: '', new_client_email: '' });

  // The server's field, as this dialog's (system_3 #12300): the name in "Paid
  // by" is sent as sender_name, and as new_client_name when Save adds it.
  const SERVER_FIELDS = {
    paid_on: 'paid_on',
    gross_cents: 'amount',
    sender_name: 'sender_name',
    new_client_name: 'sender_name',
    reference: 'reference',
    note: 'note',
    new_client_address: 'new_client_address',
    new_client_email: 'new_client_email',
  };

  const blankForm = () => ({ paid_on: '', amount: '', method: 'bank_transfer', reference: '', sender_name: '', note: '', category: 'paid_work', client_id: 0 });

  // The form as the payment stands, so Save can send only what changed.
  const formFrom = (p) => ({
    paid_on: String(p.paid_on || '').slice(0, 10),
    amount: showAmount(p.gross_cents, 'money'),
    method: p.method || 'bank_transfer',
    reference: p.reference || '',
    sender_name: p.sender_name || '',
    note: p.note || '',
    category: p.category || 'uncategorised',
    client_id: p.client_id ?? 0,
  });

  // A second way into an invoice (system_3 #8409): no PayPal import needed.
  // The payment is stored first (incoming paid work, audited); an invoice is
  // made later from the list, as for an imported payment (§3.142 Decision 1,
  // #10539 — this dialog used to make a draft itself; it no longer does).
  // Given a `payment`, the same dialog edits it (§3.143 Decision 5, system_3
  // #10694): a hand-entered payment is zirs to change in full; an imported
  // one keeps what the bank recorded; one on an issued invoice only reads.
  export default {
    name: 'ManualPaymentDialog',
    components: { AspButton, AspDateInput, AspInput, AspModal, AspSelect, AspTextarea, LineDescriptionInput, PayerBookLine, SuggestField, ModalActions, UnsentAsk },
    mixins: [unsentGuard],
    // The page's read of the client book alone (InvoicingView), so the
    // dialog can have the book read again and keep every field as typed
    // (system_3 #12393 ruling 5, N15). Without it the dialog keeps its book.
    inject: { rereadClients: { default: null } },
    props: {
      open: { type: Boolean, default: false },
      clients: { type: Array, default: () => [] },
      payment: { type: Object, default: null },
      // The refund and reversal rows stored from PayPal files that follow
      // this payment (system_3 #12350).
      followers: { type: Array, default: () => [] },
    },
    // `removed` and `edited` name the payment, so the list can leave a line
    // where its row stood (system_3 #12301).
    emits: ['update:open', 'saved', 'changed', 'open-payment', 'removed', 'edited'],
    created() {
      // armedPress.js (system_3 #12313, §3.173 Decisions 6 and 7): the
      // armed Remove, and the wait on the question's second Save.
      this.removeArm = new ArmedPress(() => (this.confirmingRemove = false));
      this.twinArm = new ArmedPress();
      // Only the newest history read is shown (system_3 #13701, after #12320).
      this.historyRead = latestRead();
    },
    beforeUnmount() {
      this.removeArm.disarm();
      this.twinArm.disarm();
      this.historyRead.cancel();
    },
    data() {
      return {
        form: blankForm(),
        categoryRule: ON_INVOICE_CATEGORY_RULE,
        saving: false,
        error: '',
        // A refusal about one field, said at that field (system_3 #12298).
        fieldErrors: noFieldErrors(),
        // The refusal standing at "Paid by" is the choice between a close
        // client and a new one, not a refusal of the name (system_3 #13288).
        payerRefusalIsChoice: false,
        hints: FIELD_HINTS,
        resolvedAsNew: false,
        // The address and email typed for a client this save will add.
        newClient: { address: '', email: '' },
        // system_3 #12360 ruling 8. The client a Save was refused for
        // (409 client_exists), offered at "Paid by" until the name changes;
        // and every client such an answer carried, matched against with the
        // book until the dialog closes.
        refusedClient: null,
        carriedClients: [],
        // The client the dialog holds (system_3 #12393 ruling 5), because the
        // field's text cannot say which of two namesakes it is: made by a
        // pick from the list, a press on "Use …", and on an edit by the
        // payment's own client. It is the match while the text fits it
        // (payerMatch.js step 0); typing lets go of it, and it ends when its
        // client leaves the book or the text no longer fits it.
        heldClient: null,
        // A Save was refused because the client exists, and the name has not
        // been typed in since: what was typed for a new client stays on
        // screen, unsent.
        existsAnswer: false,
        history: [],
        historyLoaded: false,
        historyError: '',
        confirmingRemove: false,
        removing: false,
        // The payment the server found that this one looks like (system_3
        // #12295); twinArm (created) holds when the question appeared.
        twin: null,
        // "Open" was pressed: the payment to open once this dialog closes.
        openAfterClose: null,
      };
    },
    computed: {
      // The book line under "Paid by" (system_3 #13288 rulings 1 and 3).
      payerBookLineShown() {
        return !this.fieldErrors.sender_name || this.payerRefusalIsChoice;
      },
      // What the look-alike question is about: the day, the amount and the
      // payer as Save would send them.
      twinKey() {
        return [this.form.paid_on, amountValue(this.form.amount, 'money'), this.form.sender_name.trim()].join('|');
      },
      // "A payment of €70.00 from Lena Maier on that day is already in your
      // book." The payer as the list names it: its client, else the name
      // the payment holds; with neither, no "from".
      twinLine() {
        const t = this.twin;
        if (!t) return '';
        const client = t.client_id ? this.clients.find((c) => c.id === t.client_id) : null;
        const payer = labelOf(client, this.clientLabelMap) || t.sender_name || '';
        return `A payment of ${formatMoney(t.gross_cents, t.currency)}${payer ? ` from ${payer}` : ''} on that day is already in your book.`;
      },
      // While a write runs, no exit closes and none asks (system_3 #11632).
      unsentBusy() {
        return this.saving || this.removing;
      },
      editing() {
        return !!this.payment;
      },
      imported() {
        return this.editing && this.payment.entry !== 'manual';
      },
      // The live invoice the server names (system_3 #10666); a list read
      // before that field reads as on_issued_invoice alone.
      issued() {
        if (!this.editing) return false;
        const inv = this.payment.invoice;
        return (inv && inv.status === 'issued') || (!inv && !!this.payment.on_issued_invoice);
      },
      draft() {
        return this.editing && !this.issued && !!this.payment.invoice && this.payment.invoice.status === 'draft';
      },
      draftLabel() {
        return this.draft ? `D-${this.payment.invoice.id}` : '';
      },
      invoiceNumber() {
        const inv = this.payment && this.payment.invoice;
        return (inv && inv.invoice_number) || 'this invoice';
      },
      // A payment on an issued invoice cannot be edited here, so its dialog
      // is "Payment" and its door "Open" (system_3 #12308 row 3).
      title() {
        if (!this.editing) return 'Enter payment by hand';
        return this.issued ? 'Payment' : 'Edit payment';
      },
      // Where the payer's name came from: PayPal's file, or the bank's
      // (system_3 #12308 row 4).
      payerFrom() {
        return this.editing && this.payment.source === 'paypal' ? 'from PayPal' : 'from the bank';
      },
      sourceName() {
        if (!this.editing) return '';
        if (this.payment.entry === 'manual') return 'your hand entry';
        return SOURCE_LABELS[this.payment.source] || this.payment.source || 'the import';
      },
      methodLabel() {
        return this.editing ? METHOD_LABELS[this.payment.method] || this.payment.method || '—' : '';
      },
      // Its rows in the order of counting, as the facts list names them
      // (system_3 #12350 ruling 7): the label, then "-€30.00 on 12 Nov 2026 ·
      // PayPal …"; then "Kept".
      followerFacts() {
        if (!this.editing) return [];
        return sortRefundRows(this.followers).map((r) => ({
          key: r.transaction_id,
          label: ROW_LABELS[r.kind] || r.kind,
          text: dialogRowText(r, this.payment.currency),
        }));
      },
      kept() {
        return this.editing && this.followers.length ? keptText(this.payment, this.followers) : '';
      },
      // A hand-entered payment that a row follows keeps its method and
      // reference (ruling 1).
      methodFixed() {
        return this.editing && !this.imported && !this.issued && this.followers.length > 0;
      },
      categoryLabel() {
        return this.editing ? CATEGORY_LABELS[this.payment.category] || this.payment.category : '';
      },
      // A namesake is written by its label (system_3 #12393 rulings 1-3),
      // worked out from the book the page hands the dialog, each time.
      clientLabelMap() {
        return clientLabels(this.book);
      },
      // The payment's link to a client of the book, which is live: today's
      // label, also on an issued invoice's payment (ruling 3, M23).
      clientName() {
        if (!this.editing || !this.payment.client_id) return '';
        return labelOf(this.clients.find((x) => x.id === this.payment.client_id), this.clientLabelMap);
      },
      methodOptions() {
        return Object.entries(METHOD_LABELS).map(([value, label]) => ({ value, label }));
      },
      categoryOptions() {
        return Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }));
      },
      clientOptions() {
        return [{ value: 0, label: 'No client' }, ...this.clients.map((c) => ({ value: c.id, label: labelOf(c, this.clientLabelMap) }))];
      },
      today() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      },
      // Narrowed as ze types by Decision 4's normalised "contains" (§3.142
      // Decision 2), not a plain substring match: accents, case and the
      // dropped punctuation marks never keep a real match out of the list.
      // Each entry is a client: it shows the client's label and a pick
      // writes its name (system_3 #12393 ruling 3, M15). The list narrows by
      // the name only, so "haupt" lists nothing.
      payerOptions() {
        return this.book
          .filter((c) => nameContains(c.name, this.form.sender_name))
          .map((c) => ({ key: c.id, label: labelOf(c, this.clientLabelMap), value: c.name }));
      },
      // The client book as loaded, and after it any client a refused Save
      // carried (system_3 #12360 ruling 8).
      book() {
        const extra = this.carriedClients.filter((c) => !this.clients.some((x) => x.id === c.id));
        return extra.length ? [...this.clients, ...extra] : this.clients;
      },
      // §3.142 Decision 4, against the client book, with the held client
      // as step 0 (system_3 #12393 rulings 4 and 5).
      payerMatch() {
        return matchPayer(this.form.sender_name, this.book, this.heldClient);
      },
      // The address or email typed for a new client, kept on screen and not
      // sent after a Save refused because the client exists (#12360 ruling
      // 8), until the name is typed in again.
      keepsUnsentClientDetails() {
        if (!this.existsAnswer) return false;
        return !!(this.newClient.address.trim() || this.newClient.email.trim());
      },
      // The client it is about, by its label; while the question is open,
      // "that name" (system_3 #12393 ruling 8, N17).
      notSavedLine() {
        const m = this.payerMatch;
        const client = this.refusedClient || (m.state === 'same' ? m.client : null);
        const who = client ? labelOf(client, this.clientLabelMap) : 'that name';
        return `Not saved: ${who} is already in your client book. Add these on Clients.`;
      },
      // What the hold is checked against: its client as the book now has it,
      // and the text in the field.
      holdCheck() {
        return [this.heldClient, this.book, this.form.sender_name];
      },
      // True while Save will add "Paid by" to the client book: a new name,
      // or a close one ze chose to add as new. In edit mode only when the
      // name was changed, as `editPatch` sends it only then.
      addsNewClient() {
        const name = this.form.sender_name.trim();
        if (!name) return false;
        if (this.editing && name === this.payment.sender_name) return false;
        const m = this.payerMatch;
        return m.state === 'new' || (m.state === 'close' && this.resolvedAsNew);
      },
    },
    watch: {
      confirmingRemove(on) {
        if (!on) this.removeArm.disarm();
      },
      // A line goes when what it speaks about changes (system_3 #12298
      // ruling 4): a field's at that field's change, the footer's at any.
      'form.paid_on'() {
        this.fieldErrors.paid_on = '';
      },
      'form.amount'() {
        this.fieldErrors.amount = '';
      },
      'form.sender_name'() {
        this.fieldErrors.sender_name = '';
        // A new name takes the refusal away (#12360 ruling 8).
        this.refusedClient = null;
      },
      // A hold ends when its client is gone from the book or the text no
      // longer fits it (system_3 #12393 ruling 5, M7c, N4). A client the
      // book still has is held as the book now has it.
      holdCheck() {
        const held = this.heldClient;
        if (!held) return;
        const now = this.book.find((c) => c.id === held.id);
        if (!now || !fitsClient(this.form.sender_name, now, this.book)) this.heldClient = null;
        else if (now !== held) this.heldClient = now;
      },
      'form.reference'() {
        this.fieldErrors.reference = '';
      },
      'form.note'() {
        this.fieldErrors.note = '';
      },
      'newClient.address'() {
        this.fieldErrors.new_client_address = '';
      },
      'newClient.email'() {
        this.fieldErrors.new_client_email = '';
      },
      resolvedAsNew() {
        this.fieldErrors.sender_name = '';
      },
      form: {
        deep: true,
        handler() {
          this.error = '';
        },
      },
      // Changing the day, the amount or the payer clears the question
      // (system_3 #12295 ruling 2).
      twinKey() {
        this.twin = null;
        this.twinArm.disarm();
      },
      open(isOpen) {
        if (!isOpen) {
          // A history still on its way belongs to a dialog no longer open.
          this.historyRead.cancel();
          return;
        }
        this.twin = null;
        this.twinArm.disarm();
        this.openAfterClose = null;
        this.form = this.payment ? formFrom(this.payment) : blankForm();
        this.error = '';
        this.fieldErrors = noFieldErrors();
        this.resolvedAsNew = false;
        this.newClient = { address: '', email: '' };
        this.refusedClient = null;
        this.carriedClients = [];
        this.existsAnswer = false;
        this.heldClient = this.ownClientFor(this.form.sender_name);
        this.confirmingRemove = false;
        this.history = [];
        this.historyLoaded = false;
        this.historyError = '';
        if (this.payment) this.loadHistory(this.payment.id);
        this.takeUnsentBaseline();
      },
    },
    methods: {
      // Esc, the scrim, the corner ✕, Cancel or Close, and Back (system_3
      // #11632): each asks first when something is unsent.
      onOpenChange(value) {
        if (value) return;
        this.requestClose();
      },
      closeNow() {
        this.$emit('update:open', false);
        const open = this.openAfterClose;
        this.openAfterClose = null;
        if (open) this.$emit('open-payment', open);
      },
      // "Open" is an exit like any other (system_3 #12295 review point 4):
      // with something typed it asks first, and opens the payment only once
      // this dialog has closed.
      openTwin() {
        this.openAfterClose = this.twin;
        if (!this.requestClose() && !this.unsentAsking) this.openAfterClose = null;
      },
      // What Save would send that the server does not hold, normalised as
      // Save does it. A new payment compares with the blank form, the new
      // client's details included; an edit sends only its patch.
      unsentValue() {
        if (this.editing) return { patch: this.issued || !this.payment ? {} : this.editPatch() };
        const f = this.form;
        const cents = String(f.amount).trim() ? amountValue(f.amount, 'money') : null;
        return {
          paid_on: f.paid_on,
          amount: cents === null ? String(f.amount).trim() : cents,
          method: f.method,
          reference: f.reference.trim(),
          sender_name: f.sender_name.trim(),
          note: f.note.trim(),
          resolvedAsNew: this.resolvedAsNew,
          // A changed hold is unsent input (system_3 #12393, M18).
          held: this.heldClient ? this.heldClient.id : 0,
          newClient: { address: (this.newClient.address || '').trim(), email: (this.newClient.email || '').trim() },
        };
      },
      // "Keep editing" after an armed Remove disarms it (§3.166).
      unsentKeptEditing() {
        this.confirmingRemove = false;
        this.openAfterClose = null;
      },
      writtenDay,
      formatMoney,
      // Only the newest read's answer or failure is used: one for another
      // payment, or an older read of this one, is dropped, its failure too
      // (system_3 #13701, #12320 rulings 1 and 3, review points 2 and 3).
      async loadHistory(id) {
        const current = this.historyRead.start();
        try {
          const events = await listAuditEvents('payment', id);
          if (!current()) return;
          this.history = historyLines(events, this.clients);
        } catch (err) {
          if (!current()) return;
          this.historyError = `The history could not be loaded: ${errorOf(err).message}`;
        } finally {
          if (current()) this.historyLoaded = true;
        }
      },
      // Picking a close match or typing again both re-run Decision 4 from
      // scratch; only an explicit "Add as new" click resolves a close state
      // (Decision 3: nothing is saved while that choice stands open).
      // Typing lets go of the held client (system_3 #12393 ruling 5). A pick
      // comes here too, and `onPayerPick` then holds its client.
      onPayerInput(value) {
        this.form.sender_name = value;
        this.resolvedAsNew = false;
        this.existsAnswer = false;
        this.heldClient = this.ownClientFor(value);
      },
      // On an edit, the payment's own client, while the text is the stored
      // name and step 0 accepts it (M9, N5): a letter typed and deleted
      // leaves the payment's link on screen, not a question. Else null.
      ownClientFor(text) {
        const p = this.payment;
        if (!p || !p.client_id || this.imported || this.issued) return null;
        if (String(text || '').trim() !== (p.sender_name || '')) return null;
        const own = this.book.find((c) => c.id === p.client_id);
        return own && fitsClient(text, own, this.book) ? own : null;
      },
      // A pick from the list holds its client; the field already reads its
      // name (SuggestField writes the entry's value).
      onPayerPick(entry) {
        const client = this.book.find((c) => c.id === entry.key);
        if (client) this.hold(client);
      },
      // A press on "Use …" holds that client, and the field reads its name.
      // A press that puts the stored name back is a press: its client is
      // held, not the payment's.
      useClient(client) {
        this.form.sender_name = client.name;
        this.resolvedAsNew = false;
        this.hold(client);
      },
      hold(client) {
        this.heldClient = client;
        this.refusedClient = null;
        this.fieldErrors.sender_name = '';
      },
      // The page reads the client book again and hands it to the dialog
      // (system_3 #12393 ruling 5, N15). The dialog stays open, every field
      // as typed; if the read fails, it keeps the book it has.
      async rereadBook() {
        if (!this.rereadClients) return;
        try {
          await this.rereadClients();
        } catch {
          // The book the dialog has stays.
        }
        await this.$nextTick();
      },
      resolveAsNew() {
        this.resolvedAsNew = true;
      },
      // What was typed for the new client, as the request's fields; a blank
      // one is left out.
      newClientDetails() {
        const out = {};
        const address = this.newClient.address.trim();
        const email = this.newClient.email.trim();
        if (address) out.new_client_address = address;
        if (email) out.new_client_email = email;
        return out;
      },
      // The client's own checks, each about one field: { field, text }, or
      // null when Save may go ahead.
      check() {
        if (this.editing && this.imported) return null;
        if (!this.form.paid_on) return { field: 'paid_on', text: 'Enter the date the money was received.' };
        // The amount as a bank prints it (system_3 #12311): the reader's own
        // line for what is wrong, and "above zero" for nothing or 0.
        const amount = readAmount(this.form.amount, 'money');
        if (!String(this.form.amount).trim() || amount.value === 0) return { field: 'amount', text: 'Enter an amount above zero, for example 350,00.' };
        if (amount.refusal) return { field: 'amount', text: amount.refusal };
        // A Save refused because the client exists stays refused until ze
        // presses "Use" or changes the name (system_3 #12360 ruling 8).
        if (this.refusedClient) return { field: 'sender_name', choice: true, text: this.clientExistsLine(this.refusedClient) };
        const nameChanged = !this.editing || this.form.sender_name.trim() !== this.payment.sender_name;
        // Ruling 5, step 2: Save saves nothing while the choice is open. In
        // Edit, a name ze did not change never refuses Save.
        if (this.payerMatch.state === 'several' && nameChanged) return { field: 'sender_name', choice: true, text: 'Choose which client in your book this is.' };
        if (this.payerMatch.state === 'close' && !this.resolvedAsNew && nameChanged) {
          const typed = this.form.sender_name.trim();
          return { field: 'sender_name', choice: true, text: `Choose a client from your book, or add “${typed}” as a new client.` };
        }
        return null;
      },
      // A refused Save: at its field, focused, or above the buttons with
      // focus back on the button pressed (system_3 #12298 rulings 1-3).
      // The server's refusal, in this dialog's words and at its field.
      async refuseAnswer(err, button = 'saveButton') {
        const answer = errorOf(err);
        // A Save refused because the client exists (system_3 #12360 ruling
        // 8, as #12393 ruling 5 amends it): the book is read again before
        // anything is offered, and the steps decide with it (M7d, N3). One
        // client gives the line and its one "Use …"; more than one gives the
        // question; none, a name on which the two sides differ, offers the
        // client the answer carried. The dialog stays open, every field as
        // typed, and the carried client joins the book it matches against.
        if (answer.code === 'client_exists' && answer.client) {
          await this.rereadBook();
          this.carriedClients = [...this.carriedClients.filter((c) => c.id !== answer.client.id), answer.client];
          this.existsAnswer = true;
          const m = matchPayer(this.form.sender_name, this.book);
          if (m.state === 'several') {
            this.refuse({ field: 'sender_name', choice: true, text: 'Choose which client in your book this is.' }, button);
            return;
          }
          const offered = m.state === 'same' ? m.client : answer.client;
          this.refuse({ field: 'sender_name', choice: true, text: this.clientExistsLine(offered) }, button);
          this.refusedClient = offered;
          return;
        }
        const r = refusalOf(answer, { form: 'payment' });
        this.refuse({ field: ownEntry(SERVER_FIELDS, r.field) || '', text: r.text }, button);
        // A Save that named a client the server no longer has: the refusal
        // is shown as any other, and the book is read again, which ends the
        // hold on that client (ruling 5, M7c).
        if (answer.code === 'no_such_client') await this.rereadBook();
      },
      // The words "Add client" uses for the same fact (#12264), with the
      // client's label (system_3 #12393 ruling 8).
      clientExistsLine(client) {
        return `${labelOf(client, this.clientLabelMap)} is already in your client book.`;
      },
      refuse(refusal, button = 'saveButton') {
        if (refusal.field) {
          if (refusal.field === 'sender_name') this.payerRefusalIsChoice = !!refusal.choice;
          this.fieldErrors[refusal.field] = refusal.text;
          focusAfterRefusal(this, refusal.field);
        } else {
          this.error = refusal.text;
          focusAfterRefusal(this, button);
        }
      },
      // Only the fields ze changed, and only those the server lets this row
      // change (aspirant-server invoicing_edit.go's editable sets).
      editPatch() {
        const was = formFrom(this.payment);
        const now = this.form;
        const patch = {};
        if (now.note.trim() !== was.note) patch.note = now.note.trim();
        if (!this.draft && now.category !== was.category) patch.category = now.category;
        if (this.imported) {
          if (now.client_id !== was.client_id) patch.client_id = now.client_id || null;
          return patch;
        }
        if (now.paid_on !== was.paid_on) patch.paid_on = now.paid_on;
        const cents = amountValue(now.amount, 'money');
        if (cents !== this.payment.gross_cents) patch.gross_cents = cents;
        if (now.method !== was.method) patch.method = now.method;
        if (now.reference.trim() !== was.reference) patch.reference = now.reference.trim();
        const name = now.sender_name.trim();
        // The held client is sent whenever it is not the payment's client,
        // also when the name did not change: that is how ze moves a payment
        // from one namesake to the other (system_3 #12393 ruling 5; #12360
        // ruling 8 for a client held after a refused Save).
        const held = this.payerMatch.state === 'same' && this.payerMatch.held ? this.payerMatch.client : null;
        if (held) {
          if (name !== was.sender_name) patch.sender_name = name;
          if (held.id !== was.client_id) patch.client_id = held.id;
          return patch;
        }
        if (name !== was.sender_name) {
          patch.sender_name = name;
          // §3.142 Decisions 2-4, as on create: the same client links it; a
          // new name (or a close one ze chose to add as new) adds it to zir
          // book with the payment; an empty field leaves no client.
          const m = this.payerMatch;
          if (m.state === 'same') {
            if (m.client.id !== was.client_id) patch.client_id = m.client.id;
          } else if (name && (m.state === 'new' || (m.state === 'close' && this.resolvedAsNew))) {
            patch.new_client_name = tidyName(name);
            Object.assign(patch, this.newClientDetails());
          } else if (!name && was.client_id) {
            patch.client_id = null;
          }
        }
        return patch;
      },
      async save(event) {
        // "Save as a second payment" is an armed press (#12313 ruling 1): a
        // double tap on Save does not also answer the question.
        if (this.twin && !this.twinArm.answers(event)) return;
        this.error = '';
        this.fieldErrors = noFieldErrors();
        const refused = this.check();
        if (refused) {
          this.refuse(refused);
          return;
        }
        if (this.editing) return this.saveEdit();
        this.saving = true;
        const payload = {
          paid_on: this.form.paid_on,
          gross_cents: amountValue(this.form.amount, 'money'),
          method: this.form.method,
          reference: this.form.reference.trim(),
          sender_name: this.form.sender_name.trim(),
          note: this.form.note.trim(),
        };
        if (this.payerMatch.state === 'same') {
          payload.client_id = this.payerMatch.client.id;
        } else if (this.payerMatch.state === 'new' || (this.payerMatch.state === 'close' && this.resolvedAsNew)) {
          if (payload.sender_name) {
            payload.new_client_name = tidyName(payload.sender_name);
            Object.assign(payload, this.newClientDetails());
          }
        }
        if (this.twin) payload.confirm_duplicate = true;
        try {
          const { payment, client } = await createManualPayment(payload);
          this.$emit('update:open', false);
          this.$emit('saved', { payment, client: client || null });
          this.$emit('changed');
        } catch (err) {
          const twin = lookAlikeOf(err);
          if (twin) {
            this.twin = twin;
            this.twinArm.arm(null, { watch: false });
          } else {
            await this.refuseAnswer(err);
          }
        } finally {
          this.saving = false;
        }
      },
      async saveEdit() {
        const patch = this.editPatch();
        if (!Object.keys(patch).length) {
          this.$emit('update:open', false);
          return;
        }
        this.saving = true;
        try {
          const saved = await patchPayment(this.payment.id, patch);
          this.$emit('update:open', false);
          // The stored row, from the write's own answer (system_3 #12316
          // ruling 3), as the second argument.
          this.$emit('edited', this.payment, saved);
          this.$emit('changed');
        } catch (err) {
          await this.refuseAnswer(err);
        } finally {
          this.saving = false;
        }
      },
      // Two steps, like the row's Delete it replaces: the first press arms.
      async remove(event) {
        if (!this.confirmingRemove) {
          this.confirmingRemove = true;
          this.removeArm.arm(event);
          return;
        }
        if (!this.removeArm.answers(event)) return;
        this.removeArm.disarm();
        this.removing = true;
        this.error = '';
        try {
          await removePayment(this.payment.id);
          this.$emit('update:open', false);
          this.$emit('removed', this.payment);
          this.$emit('changed');
        } catch (err) {
          await this.refuseAnswer(err, 'removeButton');
        } finally {
          this.removing = false;
          this.confirmingRemove = false;
        }
      },
    },
  };
</script>

<style scoped>
  .manual-form {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }

  .manual-form__lead,
  .manual-form__hint,
  .hint {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .manual-form__lock {
    margin: 0;
  }

  /* A payment on a draft: its Category as text, the rule close under it
     (system_3 #12317 review point 2). */
  .category-text {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
  }

  /* What the bank recorded, as plain text in two columns (§3.22: nothing
     here can be edited, so nothing looks like an input). */
  .facts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    gap: var(--space-xs) var(--space-md);
    margin: 0;
  }

  .facts div {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .facts dt {
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .history__list {
    margin: 0;
    padding-left: var(--space-lg);
    font-size: var(--text-sm);
  }

  .remove-effect {
    margin: 0;
  }

  /* Wide: date + amount, method + reference side by side (design_agent's
     sign-off on #8409); one column on a phone. */
  .manual-form__pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-md);
    align-items: end;
  }

  .manual-form__pair--top {
    align-items: start;
  }

  /* Method keeps its one-line width ("Banküberweisung (Bank transfer)" wrapped
     in a half column: operator c61550, system_3 #9965/#9968); Reference takes
     the rest of the row. Still side by side, as signed off on #8409. */
  .manual-form__pair--method {
    grid-template-columns: minmax(max-content, 3fr) 2fr;
  }

  .full-select :deep(.select) {
    display: flex;
    width: 100%;
  }

  .manual-form__error {
    margin: 0;
  }

  /* The look-alike question: a line and its door, wrapping before the door
     on a phone (system_3 #12295). Not an error: nothing was refused. */
  .manual-form__twin {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
  }

  .manual-form__twin-line {
    margin: 0;
    flex: 1 1 16rem;
  }

  /* The door is a standalone touch control on a phone: the 44px house
     target (§3.99 tier 2), as the Issuer line's Edit (#12276). */
  @media (max-width: 640px) {
    .manual-form__twin .manual-form__twin-line {
      flex-basis: 100%;
    }

    .manual-form__twin .manual-form__twin-open {
      min-height: 44px;
    }
  }

  @media (max-width: 640px) {
    .manual-form__pair {
      grid-template-columns: 1fr;
    }
  }
</style>
