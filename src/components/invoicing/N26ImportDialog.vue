<template>
  <!-- Every exit asks first when a tick or a category was changed (system_3
       #11671, §3.166; A1's guard). The summary is emitted on every close, a
       discard included. -->
  <AspModal :open="open" title="Import N26 files" size="md" @update:open="onOpenChange">
    <div class="n26" data-test="n26-review">
      <p class="n26__lead">
        Only selected payments are imported. They arrive without a category.
      </p>
      <section
        v-for="(file, f) in files"
        :key="f"
        class="n26-file"
        :aria-label="file.filename"
        data-test="n26-file"
      >
        <!-- The document kind is a fact about the file: shown once, here
             (design_agent c60358, D5). -->
        <h3 class="n26-file__name" data-test="n26-file-heading">
          <span class="n26-file__filename">{{ file.filename }}</span><template v-if="file.document_kind">
            <span class="n26-file__kind"> · {{ kindLabel(file.document_kind) }}</span></template>
        </h3>
        <p v-if="file.error" class="n26-file__error" role="alert" data-test="n26-file-error">
          {{ fileLine(file.error) }}<template v-if="copyKept(file)">
            {{ ' ' }}<span data-test="n26-file-copy-kept">{{ copyKept(file) }}</span></template>
        </p>
        <!-- A transfer from PayPal is zir own money; its payments come in through the
             PayPal import, so the server leaves it out (#9881, design_agent
             c61091). Say so, or the
             file reads as having lost a payment; when it was the file's only
             row, this line replaces the empty-file line. -->
        <template v-else>
          <!-- Each kind of left-out row is its own line, PayPal first, so a
               file with both kinds shows both (design_agent c65358, D2). -->
          <p v-if="paypalSkipped(file)" class="n26-file__none n26-file__paypal" data-test="n26-file-paypal">
            {{ paypalLine(paypalSkipped(file)) }}
          </p>
          <!-- A move between zir own account and a Space (a Round-up, a
               Monthly Rule, a plain transfer to or from a Space) is zir own
               money: the server leaves it out (system_3 #10541), and the
               dialog says so, so the counts add up to the statement. -->
          <p v-if="spaceTransferSkipped(file)" class="n26-file__none n26-file__space-transfer" data-test="n26-file-space-transfer">
            {{ spaceTransferLine(spaceTransferSkipped(file)) }}
          </p>
          <!-- A row of 0.00 moved no money: the server counts it and leaves
               it out (system_3 #12271). The file names it as it names the
               other two, so its rows add up (system_3 #12388, §3.130
               Decision 1). -->
          <p v-if="zeroAmountSkipped(file)" class="n26-file__none n26-file__zero-amount" data-test="n26-file-zero-amount">
            {{ zeroAmountLine(zeroAmountSkipped(file)) }}
          </p>
          <!-- A recognised statement that read no row at all. A month with
               no activity reads zero rows too, so this says what is known
               and what ze can check, in the empty line's muted style, not
               as an error (design_agent c65358). The kind is already in the
               heading. -->
          <p v-if="unreadableStatement(file)" class="n26-file__none n26-file__unreadable" data-test="n26-file-unreadable">
            No transaction was found in this file. If the statement lists any, the importer does not know this layout yet: try N26's CSV export of the same month instead.<template v-if="copyKept(file)">
              {{ ' ' }}<span data-test="n26-file-copy-kept">{{ copyKept(file) }}</span></template>
          </p>
          <p
            v-else-if="!(file.candidates || []).length && !paypalSkipped(file) && !spaceTransferSkipped(file) && !zeroAmountSkipped(file)"
            class="n26-file__none"
            data-test="n26-file-empty"
          >
            No incoming payments in this file.<template v-if="copyKept(file)">
              {{ ' ' }}<span data-test="n26-file-copy-kept">{{ copyKept(file) }}</span></template>
          </p>
        </template>
        <ul v-if="!file.error && (file.candidates || []).length" class="n26-rows">
          <!-- §3.114 card grammar at every width: checkbox first, payer
               top-left, amount top-right, date and reference muted beneath,
               any flag as plain muted text under that. -->
          <li
            v-for="(row, r) in file.candidates"
            :key="r"
            class="n26-row"
            data-test="n26-row"
            :data-txn="row.transaction_id"
          >
            <!-- Nothing can make an already-imported row importable, so it
                 has no checkbox at all: absent, not disabled (§3.22,
                 design_agent c60363). The spacer keeps its text in line. -->
            <span v-if="row.already_imported || isSent(f, r)" class="n26-row__nocheck" aria-hidden="true" />
            <AspCheckbox
              v-else
              :model-value="isChecked(f, r)"
              :disabled="confirming"
              :aria-label="`Import ${formatMoney(row.gross_cents, row.currency)} from ${row.sender_name} on ${writtenDay(row.paid_on)}`"
              data-test="n26-row-check"
              @update:model-value="setChecked(f, r, $event)"
            />
            <div class="n26-row__body">
              <div class="n26-row__top">
                <!-- Payer names and references are written by outside
                     payers: text interpolation only, never v-html. -->
                <span class="n26-row__payer">{{ row.sender_name }}</span>
                <strong class="nowrap n26-row__amount">{{ formatMoney(row.gross_cents, row.currency) }}</strong>
              </div>
              <span class="n26-row__muted" data-test="n26-row-meta"><span class="nowrap">{{ writtenDay(row.paid_on) }}</span><template v-if="row.note"> · <span class="n26-row__note">{{ row.note }}</span></template></span>
              <!-- A match to a payment ze removed, or deleted for good, is
                   not in zir book, so it does not say "Already imported"
                   (§3.143 Decision 6). -->
              <!-- Sent by an earlier press of this review and answered as
                   stored: nothing can make it importable again, so it has
                   no checkbox (system_3 #12321, §3.22). -->
              <span v-if="isSent(f, r)" class="n26-row__muted" data-test="n26-row-sent">Imported.</span>
              <span v-else-if="priorFlag(row)" class="n26-row__muted" data-test="n26-row-prior">{{ priorFlag(row) }}</span>
              <span v-else-if="row.already_imported" class="n26-row__muted" data-test="n26-row-imported">Already imported</span>
              <span v-else-if="row.possible_duplicate_of" class="n26-row__muted" data-test="n26-row-duplicate">{{ duplicateLine(row) }}</span>
            </div>
          </li>
        </ul>
        <!-- A statement's outgoing rows (system_3 #10417), offered as work
             expenses beside the payments, never mixed into them. -->
        <ExpenseCandidatesSection
          v-if="!file.error && (file.expense_candidates || []).length"
          :items="expenseItems(f)"
          :categories="categories"
          :category-list="categoryList"
          :disabled="confirming"
          @update:checked="setExpenseChecked"
          @update:category="setExpenseCategory"
        />
      </section>
      <p v-if="error" class="n26__error refusal" role="alert" data-test="n26-error">{{ error }}</p>
    </div>
    <template #footer>
      <div class="n26-footer">
        <p v-if="!importable" class="n26-footer__note" data-test="n26-nothing">{{ nothingLine }}</p>
        <UnsentAsk v-if="unsentAsking" @keep="keepEditing" @discard="discardUnsent" />
        <ModalActions v-else>
          <template v-if="importable">
            <AspButton variant="secondary" :disabled="confirming" data-test="n26-cancel" @click="onOpenChange(false)">Cancel</AspButton>
            <AspButton :loading="confirming" :disabled="nothingTicked" data-test="n26-confirm" @click="confirm">
              {{ confirmLabel }}
            </AspButton>
          </template>
          <AspButton v-else variant="secondary" data-test="n26-close" @click="onOpenChange(false)">Close</AspButton>
        </ModalActions>
        <!-- States what enables the primary (§3.114, c60358 item 4). -->
        <p v-if="importable && nothingTicked && !unsentAsking" class="n26-footer__note n26-footer__note--end" data-test="n26-tick-hint">
          Select at least one row to import.
        </p>
      </div>
    </template>
  </AspModal>
</template>

<script>
  import { AspButton, AspCheckbox, AspModal } from '@aspirant/design-system';
  import ExpenseCandidatesSection from './ExpenseCandidatesSection.vue';
  import ModalActions from './ModalActions.vue';
  import UnsentAsk from './UnsentAsk.vue';
  import { unsentGuard } from './unsentGuard.js';
  import {
    N26_KIND_LABELS,
    confirmN26Expenses,
    confirmN26Rows,
    copyKeptSentence,
    countPrior,
    errorOf,
    writtenDay,
    formatMoney,
    listExpenseCategories,
    n26FileErrorReason,
    priorFlag,
  } from './api.js';
  import { latestRead } from './latestRead.js';
  import { liveNames } from './expenseCategories.js';
  import { n26FileLine, refusalOf, reviewRowName } from './refusals.js';

  // Two payment-confirm answers as one: every count added.
  function addResults(a, b) {
    if (!a) return { ...b };
    const out = { ...a };
    for (const [k, v] of Object.entries(b || {})) if (typeof v === 'number') out[k] = (out[k] || 0) + v;
    return out;
  }

  // Every book has this category (the server seeds it), so it is the
  // default and the fallback when the list cannot be read.
  const EXPENSE_CATEGORY_DEFAULT = 'other';

  // The confirm-each-row step of the N26 import (system_3 #9760-B1). The
  // server has parsed the files and stored nothing; this dialog posts back
  // only the rows the owner keeps ticked. A row already imported has no
  // checkbox, and one with the same date and amount as a stored payment (often
  // the same transfer, seen once on its confirmation and again on a
  // statement) starts unticked. The server re-validates and dedupes anyway.
  export default {
    name: 'N26ImportDialog',
    components: { AspButton, AspCheckbox, AspModal, ExpenseCandidatesSection, ModalActions, UnsentAsk },
    mixins: [unsentGuard],
    props: {
      open: { type: Boolean, default: false },
      // The parse response: [{ filename, document_kind, candidates,
      // expense_candidates, skipped, error, copy_expires_at }].
      files: { type: Array, default: () => [] },
      // The stored payments, to name the one a look-alike row matches.
      payments: { type: Array, default: () => [] },
    },
    emits: ['update:open', 'imported'],
    data() {
      return {
        checked: {},
        // Per outgoing row, keyed like `checked`: { checked, category }.
        expenseState: {},
        categories: [EXPENSE_CATEGORY_DEFAULT],
        categoryList: [],
        // The payment rows a press of this review sent and the server
        // answered as stored, keyed like `checked`, and the counts of those
        // answers added up (system_3 #12321). A later press sends every
        // ticked row not among them, so a row ticked after a half-failed
        // press is sent too, and none is sent twice.
        sent: {},
        paymentsResult: null,
        confirming: false,
        error: '',
      };
    },
    computed: {
      // While the confirm is in flight no exit closes the dialog and none
      // asks (§3.166 Decision 4); the shared guard reads this (system_3
      // #12322 ruling 2).
      unsentBusy() {
        return this.confirming;
      },
      rows() {
        const out = [];
        this.files.forEach((file, f) => (file.candidates || []).forEach((row, r) => out.push({ f, r, row })));
        return out;
      },
      expenseRows() {
        const out = [];
        this.files.forEach((file, f) =>
          (file.error ? [] : file.expense_candidates || []).forEach((row, r) => out.push({ f, r, row })));
        return out;
      },
      importable() {
        return [...this.rows, ...this.expenseRows].some(({ row }) => !row.already_imported);
      },
      // The ticked payment rows the button will send: never one already sent.
      checkedRows() {
        return this.rows.filter(({ f, r }) => this.isChecked(f, r) && !this.isSent(f, r)).map(({ row }) => row);
      },
      sentRows() {
        return this.rows.filter(({ f, r }) => this.isSent(f, r)).map(({ row }) => row);
      },
      // The ticked outgoing rows as the expense confirm takes them.
      checkedExpenses() {
        return this.expenseRows
          .filter(({ f, r, row }) => !row.already_imported && this.expenseOf(f, r).checked)
          .map(({ f, r, row }) => ({
            transaction_id: row.transaction_id,
            paid_on: row.paid_on,
            currency: row.currency,
            amount_cents: row.amount_cents,
            payee_name: row.payee_name,
            note: row.note,
            category: this.expenseOf(f, r).category,
          }));
      },
      nothingTicked() {
        return this.checkedRows.length === 0 && this.checkedExpenses.length === 0;
      },
      confirmLabel() {
        const n = this.checkedRows.length;
        const payments = `${n} payment${n === 1 ? '' : 's'}`;
        const e = this.checkedExpenses.length;
        if (!e) return `Import ${payments}`;
        const expenses = `${e} expense${e === 1 ? '' : 's'}`;
        return n ? `Import ${payments} and ${expenses}` : `Import ${expenses}`;
      },
      // Rows the server left out because their payer is PayPal (#9881).
      paypalTotal() {
        return this.files.reduce((n, file) => n + this.paypalSkipped(file), 0);
      },
      // Rows the server left out as moves between zir own account and a
      // Space (system_3 #10541): zir own money, not a payment or expense.
      spaceTransferTotal() {
        return this.files.reduce((n, file) => n + this.spaceTransferSkipped(file), 0);
      },
      // Rows of 0.00 the server counted and left out (system_3 #12271).
      zeroAmountTotal() {
        return this.files.reduce((n, file) => n + this.zeroAmountSkipped(file), 0);
      },
      nothingLine() {
        if (this.rows.length || this.expenseRows.length) return 'Nothing new to import: every row is already imported.';
        // Each kind of left-out row present, in the files' order: PayPal,
        // Spaces, 0.00 (system_3 #12388 ruling 3).
        const kinds = [
          this.paypalTotal && 'a transfer from PayPal',
          this.spaceTransferTotal && 'a move between your account and your Spaces',
          this.zeroAmountTotal && 'a row of €0.00',
        ].filter(Boolean);
        if (kinds.length === 1 && this.paypalTotal) return 'Nothing to import: every payment read is a transfer from PayPal.';
        if (kinds.length) {
          const joined = kinds.length === 1 ? kinds[0] : `${kinds.slice(0, -1).join(', ')} or ${kinds[kinds.length - 1]}`;
          return `Nothing to import: every row read is ${joined}.`;
        }
        return 'Nothing to import: no payment could be read from these files.';
      },
    },
    // Made before the immediate watchers first run (system_3 #13701).
    beforeCreate() {
      this.categoriesRead = latestRead();
    },
    beforeUnmount() {
      this.categoriesRead.cancel();
    },
    watch: {
      // A new set of files starts from the defaults.
      files: {
        immediate: true,
        handler() {
          const checked = {};
          for (const { f, r, row } of this.rows) {
            checked[`${f}:${r}`] = !row.already_imported && !row.possible_duplicate_of;
          }
          this.checked = checked;
          // Outgoing rows start unticked: most of a statement's spending is
          // not work. Each starts in the catch-all category.
          const expenseState = {};
          for (const { f, r } of this.expenseRows) {
            expenseState[`${f}:${r}`] = { checked: false, category: EXPENSE_CATEGORY_DEFAULT };
          }
          this.expenseState = expenseState;
          this.sent = {};
          this.paymentsResult = null;
          this.error = '';
          if (this.expenseRows.length) this.loadCategories();
          // The rows as they arrive (incoming ticked, outgoing not) are the
          // baseline (system_3 #11671).
          this.takeUnsentBaseline();
        },
      },
      // Opened again on the same files: what is on screen is where it starts.
      open(isOpen) {
        if (isOpen) this.takeUnsentBaseline();
      },
    },
    methods: {
      writtenDay,
      formatMoney,
      priorFlag,
      kindLabel(kind) {
        return N26_KIND_LABELS[kind] || kind;
      },
      // The file's own line, in zir words (system_3 #12300, c77188 group 5).
      fileLine(fileError) {
        return n26FileLine(fileError);
      },
      // Present only on a file the server failed and kept a copy of (#10567).
      copyKept(file) {
        return copyKeptSentence(file.copy_expires_at);
      },
      paypalSkipped(file) {
        return (file.skipped && file.skipped.paypal_transfer) || 0;
      },
      paypalLine(n) {
        // States the rule, not that zir PayPal file is already in: ze may
        // import N26 first (design_agent c61091, D2).
        return n === 1
          ? '1 transfer from PayPal left out: its payments come in through your PayPal import.'
          : `${n} transfers from PayPal left out: their payments come in through your PayPal import.`;
      },
      spaceTransferSkipped(file) {
        return (file.skipped && file.skipped.space_transfer) || 0;
      },
      spaceTransferLine(n) {
        return n === 1
          ? '1 move between your account and a Space left out: it is your own money, not a payment or an expense.'
          : `${n} moves between your account and your Spaces left out: they are your own money, not payments or expenses.`;
      },
      zeroAmountSkipped(file) {
        return (file.skipped && file.skipped.zero_amount) || 0;
      },
      zeroAmountLine(n) {
        return n === 1 ? '1 row of €0.00 left out: it moved no money.' : `${n} rows of €0.00 left out: they moved no money.`;
      },
      // A statement/Kontoaktivität file that read cleanly but found nothing
      // in either direction: distinct from a file that legitimately has
      // only outgoing rows (then "No incoming payments" already says so
      // accurately) or whose empty read is already explained by a skip.
      unreadableStatement(file) {
        return (
          file.document_kind === 'n26_account_statement' &&
          !(file.candidates || []).length &&
          !(file.expense_candidates || []).length &&
          !this.paypalSkipped(file) &&
          !this.spaceTransferSkipped(file) &&
          !this.zeroAmountSkipped(file)
        );
      },
      // Name the stored payment a look-alike row matches, when it is loaded.
      duplicateLine(row) {
        const match = this.payments.find((p) => p.id === row.possible_duplicate_of);
        if (match && match.sender_name) {
          return `Same date and amount as ${match.sender_name}'s payment on ${writtenDay(match.paid_on)}. Select it only if it is a different payment.`;
        }
        return 'Same date and amount as a payment already here. Select it only if it is a different payment.';
      },
      isChecked(f, r) {
        return !!this.checked[`${f}:${r}`];
      },
      isSent(f, r) {
        return !!this.sent[`${f}:${r}`];
      },
      // The line of a half-failed press names that press's state: a change
      // of tick clears it (system_3 #12321).
      setChecked(f, r, on) {
        this.checked = { ...this.checked, [`${f}:${r}`]: on };
        this.error = '';
      },
      // Only the newest read's answer or failure is used: an older read's
      // late failure must not cut the list down to the catch-all (#13701).
      async loadCategories() {
        const current = this.categoriesRead.start();
        try {
          // Live categories only: a removed one is not offered for a new choice
          // (§3.161 Decision 5, system_3 #11580).
          const list = await listExpenseCategories();
          if (!current()) return;
          const names = liveNames(list).filter(Boolean);
          if (names.length) {
            this.categories = names;
            this.categoryList = list;
          }
        } catch (err) {
          if (!current()) return;
          // The picker still offers the catch-all; the server checks the rest.
          this.categories = [EXPENSE_CATEGORY_DEFAULT];
        }
      },
      expenseOf(f, r) {
        return this.expenseState[`${f}:${r}`] || { checked: false, category: EXPENSE_CATEGORY_DEFAULT };
      },
      expenseItems(f) {
        return this.expenseRows
          .filter((e) => e.f === f)
          .map(({ r, row }) => ({ key: `${f}:${r}`, row, ...this.expenseOf(f, r) }));
      },
      setExpenseChecked(key, on) {
        this.expenseState = { ...this.expenseState, [key]: { ...this.expenseState[key], checked: on } };
        this.error = '';
      },
      setExpenseCategory(key, category) {
        this.expenseState = { ...this.expenseState, [key]: { ...this.expenseState[key], category } };
      },
      // However the dialog is dismissed, the summary is still emitted, so a
      // file that could not be read stays named after it closes (c60358
      // item 2, D2). A row not sent is skipped, or not added on the money-out
      // side (system_3 #12271).
      close(value) {
        if (this.confirming || value) return;
        this.finish(this.paymentsResult || { confirmed: 0, duplicates: 0 }, this.sentRows, null);
      },
      // Esc, the scrim, the corner ✕, Cancel or Close, and Back: each asks
      // first when a tick or a category was changed (§3.166).
      onOpenChange(value) {
        if (value) return;
        this.requestClose();
      },
      // The close it always had: the summary, then closed.
      closeNow() {
        this.close(false);
      },
      unsentValue() {
        const exp = Object.fromEntries(Object.entries(this.expenseState).map(([k, v]) => [k, [!!v.checked, v.category]]));
        return { checked: this.checked, expenses: exp };
      },
      finish(result, posted, expenses) {
        const alreadyImported = this.rows.filter(({ row }) => row.already_imported).length;
        // Rows matching a record ze removed or deleted for good, in either
        // direction (§3.143 Decision 6, design_agent c66225). The review shows
        // them without a checkbox, so they are counted from their flags; a
        // confirm counts any the server met anyway. They are printed apart
        // from "already imported", so that count leaves them out.
        const payPrior = countPrior(this.rows.map(({ row }) => row));
        const expPrior = countPrior(this.expenseRows.map(({ row }) => row));
        const ex = expenses || {};
        // Payment rows on the payment sentence, expense rows on the expense
        // sentence: "rows read" counts payment rows only, so mixing them
        // broke the line's sum (§3.130; #10634 dogfood, c66307).
        const removedEarlier = payPrior.removed + (result.removed_earlier || 0);
        const deletedEarlier = payPrior.deleted + (result.deleted_earlier || 0);
        const paymentDuplicates = result.duplicates + alreadyImported
          - payPrior.removed - payPrior.deleted
          - (result.removed_earlier || 0) - (result.deleted_earlier || 0);
        // A row that looks like a stored payment starts unticked; not sent,
        // it is counted on its own: "skipped" is only zir own unticking
        // (system_3 #12271 ruling 2, §3.130 Decision 4).
        const lookedAlike = this.rows
          .filter(({ f, r, row }) => !row.already_imported && row.possible_duplicate_of && !this.isSent(f, r)).length;
        // The money-out side the same way: every expense row is added,
        // already in the book (removed and deleted earlier apart), or not
        // added. Only what a press sent counts as sent, so a dismissal after
        // a refused expense confirm reads every offered row as not added
        // (#12271 review points 1-3).
        const expAlready = this.expenseRows.filter(({ row }) => row.already_imported).length;
        const expSent = (ex.confirmed || 0) + (ex.duplicates || 0);
        const expRemoved = expPrior.removed + (ex.removed_earlier || 0);
        const expDeleted = expPrior.deleted + (ex.deleted_earlier || 0);
        this.$emit('imported', {
          files: this.files.length,
          failures: this.files
            .filter((file) => file.error)
            .map((file) => ({ filename: file.filename, reason: n26FileErrorReason(file.error) })),
          // A recognised file that read no transaction stays named after the
          // dialog closes, like a failure (design_agent c65358, §3.127
          // Decision 5).
          unreadable: this.files.filter((file) => !file.error && this.unreadableStatement(file)).map((file) => file.filename),
          // Every data row of the files: money in, money out, and the rows
          // left out, so the line adds up to the files picked (system_3
          // #12271, amending #10634's payment rows only).
          rows_read: this.rows.length + this.expenseRows.length
            + this.paypalTotal + this.spaceTransferTotal + this.zeroAmountTotal,
          payment_rows: this.rows.length,
          expense_rows: this.expenseRows.length,
          paypal_transfers: this.paypalTotal,
          space_transfers: this.spaceTransferTotal,
          zero_amounts: this.zeroAmountTotal,
          imported: result.confirmed,
          duplicates: Math.max(0, paymentDuplicates),
          removed_earlier: removedEarlier,
          deleted_earlier: deletedEarlier,
          looked_alike: lookedAlike,
          skipped: this.rows.length - alreadyImported - posted.length - lookedAlike,
          // Outgoing rows added to the expense book (system_3 #10432).
          expenses_added: ex.confirmed || 0,
          expenses_already: Math.max(0, expAlready + (ex.duplicates || 0) - expRemoved - expDeleted),
          expenses_removed_earlier: expRemoved,
          expenses_deleted_earlier: expDeleted,
          expenses_not_added: this.expenseRows.length - expAlready - expSent,
        });
        this.$emit('update:open', false);
      },
      // Each press sends every ticked row the button names: the payments not
      // sent before, then the expenses (system_3 #12321, §3.130 Decision 4).
      // The confirm answers with counts, not rows, so the rows of a payments
      // request that succeeded are marked sent here; the result line adds
      // up every press.
      async confirm() {
        const keys = this.rows.filter(({ f, r }) => this.isChecked(f, r) && !this.isSent(f, r)).map(({ f, r }) => `${f}:${r}`);
        const rows = this.checkedRows;
        const expenses = this.checkedExpenses;
        if (!rows.length && !expenses.length) return;
        this.confirming = true;
        this.error = '';
        let paymentsSent = false;
        try {
          if (rows.length) {
            const res = await confirmN26Rows(rows);
            this.paymentsResult = addResults(this.paymentsResult, res);
            this.sent = { ...this.sent, ...Object.fromEntries(keys.map((k) => [k, true])) };
            paymentsSent = true;
          }
          const expenseResult = expenses.length ? await confirmN26Expenses(expenses) : { confirmed: 0, duplicates: 0 };
          this.confirming = false;
          this.finish(this.paymentsResult || { confirmed: 0, duplicates: 0 }, this.sentRows, expenseResult);
        } catch (err) {
          // When this press's payments went through and its expenses did
          // not, say so: the next press sends only what is still ticked. The
          // refused row is among what failed, named by its payer and day
          // (system_3 #12300 ruling 3): this press's expenses once its
          // payments went through or when it sent none, else its payments.
          const answer = errorOf(err);
          const expensesFailed = paymentsSent || !rows.length;
          const failedRows = expensesFailed ? expenses : rows;
          const payerOf = expensesFailed ? (row) => row.payee_name : (row) => row.sender_name;
          const message = refusalOf(answer, { form: 'n26', rowName: reviewRowName(failedRows, answer.item, payerOf) }).text;
          if (paymentsSent) this.error = `The payments were imported, but the expenses were not. ${message}`;
          else if (!rows.length) this.error = `The expenses were not imported. ${message}`;
          else this.error = message;
          this.confirming = false;
        }
      },
    },
  };
</script>

<style scoped>
  .n26 {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }

  .n26__lead {
    margin: 0;
  }

  .n26-file__name {
    margin: 0 0 var(--space-xs);
    font-size: var(--text-base);
  }

  /* A bank's file name is one long token; let it break rather than widen
     the dialog past a phone's width. */
  .n26-file__filename {
    overflow-wrap: anywhere;
  }

  .n26-file__kind {
    color: var(--text-muted);
    font-weight: normal;
  }

  .n26-file__none {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
  }

  .n26-file__paypal {
    margin-bottom: var(--space-xs);
  }

  /* Consecutive left-out lines sit the same gap apart, whichever kinds a
     file has (system_3 #12388): the 0.00 line after the Spaces line had none. */
  .n26-file__none + .n26-file__none {
    margin-top: var(--space-xs);
  }

  .n26-file__error,
  .n26__error {
    margin: 0;
  }

  .n26-rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  /* The payment card grammar of the Payments tab on a phone (§3.114). */
  .n26-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-lg);
  }

  .n26-row__nocheck {
    flex: none;
    width: 1rem;
  }

  .n26-row__body {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    min-width: 0;
    flex: 1;
  }

  .n26-row__top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .n26-row__payer {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .n26-row__amount {
    font-variant-numeric: tabular-nums;
  }

  .n26-row__muted {
    color: var(--text-muted);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .n26-row__note {
    white-space: pre-line;
  }

  .nowrap {
    white-space: nowrap;
  }

  .n26-footer {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    width: 100%;
  }

  .n26-footer__note {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
  }

  .n26-footer__note--end {
    text-align: right;
  }

  @media (max-width: 640px) {
    .n26-footer__note--end {
      text-align: left;
    }
  }

  /* Below 640px the bare tick box has a 44x44 hit area (system_3 #12287
     ruling 8, as the Invoices card's): its label grows to 44px, the box drawn
     where it was, and negative margins give the row back all but 8px of it.
     The area reaches from the row's padding edge above the box to 14px left
     of it, and ends 6px into the gap before the text, which moves 8px right,
     so a tap on the text is still the text's. */
  @media (max-width: 640px) {
    .n26-row > :deep(.checkbox) {
      flex: none;
      box-sizing: border-box;
      width: 44px;
      height: 44px;
      align-items: flex-start;
      justify-content: center;
      padding-top: var(--space-sm);
      margin: calc(-1 * var(--space-sm)) -6px calc(var(--space-sm) - 28px) -14px;
    }

    /* A row with no box keeps the same room, so its text stays in line. */
    .n26-row__nocheck {
      width: 24px;
    }
  }
</style>
