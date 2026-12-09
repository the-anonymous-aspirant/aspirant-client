<template>
  <!-- "Enter expense by hand" opens in the date, its first field; "Edit
       expense" opens on its panel, to read first (system_3 #12303 ruling 1). -->
  <AspModal :open="open" :title="title" :initial-focus="editing ? null : '[data-test=expense-date]'" size="md" @update:open="onOpenChange">
    <!-- While the footer asks before discarding (system_3 #11632), the form
         stays in view and cannot be changed. -->
    <form class="manual-form" data-test="expense-form" novalidate :inert="unsentAsking || undefined" @submit.prevent="save">
      <p v-if="!editing" class="manual-form__lead">Enter a work expense — money going out, for your own bookkeeping.</p>
      <!-- What the bank recorded, as text: nothing can make it editable
           (§3.143 Decision 5, §3.22). An import stores the bank's payee name
           as the reference (aspirant-server invoicing_n26.go and
           invoicing_payments.go), so it reads once, as who was paid. -->
      <template v-else-if="imported">
        <p class="manual-form__lead" data-test="edit-imported-lead">
          These details came from {{ sourceName }} and can't be changed. If they were read wrong, remove this expense and enter it by hand.
        </p>
        <dl class="facts" data-test="edit-facts">
          <div><dt>Date paid</dt><dd>{{ writtenDay(expense.paid_on) }}</dd></div>
          <div><dt>Amount</dt><dd>{{ formatMoney(expense.amount_cents, expense.currency) }}</dd></div>
          <div v-if="bankPayee"><dt>Paid to ({{ payeeFrom }})</dt><dd>{{ bankPayee }}</dd></div>
          <div><dt>Source</dt><dd>{{ sourceName }}</dd></div>
        </dl>
      </template>

      <template v-if="!imported">
        <div class="manual-form__pair manual-form__pair--top">
          <!-- A refusal is the field's error: under the input, outside the
               label, and named by it (system_3 #12298, #12811). -->
          <AspDateInput type="date"
            ref="paid_on"
            v-model="form.paid_on"
            label="Date paid"
            :max="today"
            :error="fieldErrors.paid_on"
            data-test="expense-date"
          />
          <AspInput ref="amount" v-model="form.amount" label="Amount (€)" inputmode="decimal" placeholder="45,99" :error="fieldErrors.amount" data-test="expense-amount" />
        </div>
        <!-- Who ze paid, the row's who (§3.143 Decision 3): stored as the
             expense's payee, next to when and how much. -->
        <AspInput ref="payee" v-model="form.payee" label="Paid to (optional)" :error="fieldErrors.payee" data-test="expense-payee" />
      </template>

      <!-- A new category is typed in the list and saved with the expense;
           one ze added is removed or restored under the field (§3.161
           Decisions 1-4, system_3 #11580). Under the field, in this order:
           the action when it can act, one muted line, a refusal's reason. -->
      <div class="manual-form__full full-select category-field">
        <AspSelect
          ref="category"
          v-model="form.category"
          searchable
          addable
          search-placeholder="Type to filter or add"
          :options="categoryOptions"
          label="Category"
          data-test="expense-category"
          @add="addCategory"
        />
        <AspButton
          v-if="categoryUnder.action"
          variant="ghost"
          size="sm"
          type="button"
          class="category-field__action"
          :loading="categoryBusy"
          :disabled="saving"
          :aria-label="categoryUnder.action.aria"
          :data-kind="categoryUnder.action.kind"
          data-test="expense-category-action"
          @click="runCategoryAction(categoryUnder.action)"
        >
          {{ categoryUnder.action.label }}
        </AspButton>
        <p class="manual-form__hint" data-test="expense-category-hint">{{ categoryLine }}</p>
        <!-- A new category the Book's list would leave out (system_3 #12284):
             the line says so and the tick offers to count it, saved with the
             expense. Ticked, the line under it says how long that lasts. -->
        <template v-if="offersCountInBook">
          <AspCheckbox
            v-model="countInBook"
            label="Count it in the Book"
            :disabled="saving"
            class="category-field__count"
            data-test="expense-count-in-book"
          />
          <p v-if="countInBook" class="manual-form__hint" data-test="expense-count-in-book-line">{{ bookForNew.afterSave }}</p>
        </template>
        <p v-if="categoryError" class="manual-form__error refusal" role="alert" data-test="expense-category-error">{{ categoryError }}</p>
      </div>

      <AspInput
        v-if="!imported"
        ref="reference"
        v-model="form.reference"
        label="Reference (optional)"
        :error="fieldErrors.reference"
        data-test="expense-reference"
      />
      <LineDescriptionInput ref="note" v-model="form.note" label="What it was for (optional)" data-test="expense-note" />
      <p v-if="fieldErrors.note" class="manual-form__error refusal" role="alert" data-test="expense-note-error">{{ fieldErrors.note }}</p>

      <!-- The receipt, from the start (system_3 #11510, operator c70883 on
           #10985; design ack on #11510). An upload needs the expense's id,
           so the picked file waits in the browser and goes up straight after
           Save has created the expense: the Receipt dialog's own call and
           limits, only sooner. A new entry only: an expense that exists keeps
           its receipt on its row (D5). No preview here; the Receipt dialog is
           where a receipt is looked at. -->
      <div v-if="!editing" class="receipt-pick" data-test="expense-receipt">
        <span id="expense-receipt-label" class="receipt-pick__label">Receipt (optional)</span>
        <input
          ref="receiptInput"
          type="file"
          accept="image/png,image/jpeg,application/pdf"
          class="receipt-pick__input"
          tabindex="-1"
          aria-hidden="true"
          data-test="expense-receipt-input"
          @change="onReceiptPicked"
        />
        <div class="receipt-pick__actions">
          <AspButton
            variant="secondary"
            size="sm"
            type="button"
            :disabled="saving"
            aria-describedby="expense-receipt-label"
            data-test="expense-receipt-attach"
            @click="$refs.receiptInput.click()"
          >
            {{ receiptFile ? 'Choose a different file' : 'Attach receipt' }}
          </AspButton>
          <AspButton v-if="receiptFile" variant="ghost" size="sm" type="button" :disabled="saving" data-test="expense-receipt-remove" @click="clearReceipt">
            Remove
          </AspButton>
        </div>
        <p v-if="receiptFile" class="receipt-pick__file" data-test="expense-receipt-file">{{ receiptFile.name }} · {{ receiptSize }}</p>
        <p v-else class="manual-form__hint" data-test="expense-receipt-hint">PDF, PNG or JPEG, up to 5 MB.</p>
        <p v-if="receiptError" class="manual-form__error refusal" role="alert" data-test="expense-receipt-error">{{ receiptError }}</p>
      </div>

      <!-- §3.143 Decision 5: what changed before, one tap away. Events come
           newest first. -->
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
      <ModalActions v-else :refusal="error" refusal-test="expense-error">
        <!-- A look-alike is asked about once, never refused (system_3 #12295):
             two expenses of one amount on one day can both be real. It is the
             answer to the Save press, so it sits above the buttons as a
             refused Save does (#12298 ruling 2). "Open" goes to that expense,
             asking first when something is typed (§3.166). -->
        <template v-if="twin" #notice>
          <div class="manual-form__twin" role="status" data-test="expense-twin">
            <p class="manual-form__twin-line" data-test="expense-twin-line">{{ twinLine }}</p>
            <AspButton variant="secondary" size="sm" class="manual-form__twin-open" data-test="expense-twin-open" @click="openTwin">Open</AspButton>
          </div>
        </template>
        <!-- Remove arms first (§3.143 Decision 6). An expense is never on an
             invoice, so removing it changes nothing else. -->
        <template v-if="editing" #destructive>
          <AspButton ref="removeButton" :variant="confirmingRemove ? 'destructive' : 'ghost'" :loading="removing" data-test="edit-remove" @click="remove">
            {{ confirmingRemove ? 'Remove this expense' : 'Remove' }}
          </AspButton>
        </template>
        <AspButton variant="secondary" :disabled="unsentBusy" data-test="expense-cancel" @click="onOpenChange(false)">Cancel</AspButton>
        <AspButton ref="saveButton" :loading="saving" data-test="expense-save" @click="save">{{ editing ? 'Save changes' : twin ? 'Save as a second expense' : 'Save expense' }}</AspButton>
      </ModalActions>
    </template>
  </AspModal>
</template>

<script>
  import { AspButton, AspCheckbox, AspDateInput, AspInput, AspModal, AspSelect } from '@aspirant/design-system';
  import LineDescriptionInput from './LineDescriptionInput.vue';
  import ModalActions from './ModalActions.vue';
  import UnsentAsk from './UnsentAsk.vue';
  import { unsentGuard } from './unsentGuard.js';
  import { historyLines } from './auditHistory.js';
  import { ArmedPress } from './armedPress.js';
  import { amountValue, readAmount, showAmount } from './amounts.js';
  import { categoryOptions, categoryState, findCategory, namesWithOwn } from './expenseCategories.js';
  import { newCategoryInBook } from './bookSelection.js';
  import {
    SOURCE_LABELS,
    createManualExpense,
    errorOf,
    writtenDay,
    formatMoney,
    listAuditEvents,
    lookAlikeOf,
    patchExpense,
    removeExpense,
    removeExpenseCategory,
    restoreExpenseCategory,
    uploadExpenseReceipt,
  } from './api.js';
  import { latestRead } from './latestRead.js';
  import { focusAfterRefusal } from './refusalFocus.js';
  import { ownEntry, refusalOf } from './refusals.js';
  import { pickRefusal } from './pickedFile.js';

  const noFieldErrors = () => ({ paid_on: '', amount: '', payee: '', reference: '', note: '' });

  // The server's field, as this dialog's (system_3 #12300). The category's
  // line is said under its own field.
  const SERVER_FIELDS = { paid_on: 'paid_on', amount_cents: 'amount', payee: 'payee', reference: 'reference', note: 'note' };

  // A refusal about the category itself shows under the field; any other
  // under the form (§3.161 Decision 2). invalid_category: a typed name that
  // cannot be a category; removed_category: a category removed since the list
  // was loaded (aspirant-server invoicing_expense_categories.go).
  const CATEGORY_REFUSALS = ['invalid_category', 'removed_category'];
  // A refusal at the server's category field is said there, whatever its code
  // (system_3 #12300: too_long and hidden_characters too).

  // A receipt picked on a new entry is checked at the pick, so a refusal
  // comes before the expense is created (system_3 #11510). The check is
  // shared with the Receipt dialog and the issuer's logo (#12304).

  const blankForm = () => ({ paid_on: '', amount: '', payee: '', category: 'other', reference: '', note: '' });

  // The form as the expense stands, so Save can send only what changed.
  const formFrom = (e) => ({
    paid_on: String(e.paid_on || '').slice(0, 10),
    amount: showAmount(e.amount_cents, 'money'),
    payee: e.payee || '',
    category: e.category || 'other',
    reference: e.reference || '',
    note: e.note || '',
  });

  // A work expense entered by hand (system_3 #10414-A): stored directly, no
  // draft or invoice step — an expense is never invoiced. The category list
  // is the owner's own (seeded with ten starter types, extendable, #10424).
  // Given an `expense`, the same dialog edits it (§3.143 Decision 5, system_3
  // #10695): a hand-entered expense is zirs to change in full; an imported
  // one keeps what the bank recorded, and only its category and what it was
  // for change (aspirant-server invoicing_edit.go refuses the rest).
  export default {
    name: 'ManualExpenseDialog',
    components: { AspButton, AspCheckbox, AspDateInput, AspInput, AspModal, AspSelect, LineDescriptionInput, ModalActions, UnsentAsk },
    mixins: [unsentGuard],
    props: {
      open: { type: Boolean, default: false },
      categories: { type: Array, default: () => [] },
      expense: { type: Object, default: null },
      // What the Book counts, { selection, presets }, or null when it could
      // not be read (system_3 #12284).
      book: { type: Object, default: null },
    },
    // category-updated: a category Remove or Restore changed, as the server
    // now has it, for the page's list. categories-changed: a Save added or
    // restored a category, so the page reloads its list.
    // `removed` and `edited` name the expense, so the list can leave a line
    // where its row stood (system_3 #12301).
    emits: ['update:open', 'changed', 'category-updated', 'categories-changed', 'open-expense', 'removed', 'edited'],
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
        saving: false,
        error: '',
        // A refusal about one field, said at that field (system_3 #12298).
        fieldErrors: noFieldErrors(),
        // A name chosen from the select's add row: in the field and in its
        // options until it is saved or dropped (§3.161 Decision 2).
        added: '',
        // A category removed here while the expense is not saved with it: the
        // field returned to `justRemovedField`, and until it changes the
        // action offers the removed one back (§3.161 Decision 4).
        justRemoved: '',
        justRemovedField: '',
        // "Count it in the Book", for a new category the Book's list leaves
        // out (system_3 #12284). Unticked until ze ticks it.
        countInBook: false,
        categoryBusy: false,
        categoryError: '',
        history: [],
        historyLoaded: false,
        historyError: '',
        confirmingRemove: false,
        removing: false,
        // A receipt picked for a new entry, held in the browser until Save.
        receiptFile: null,
        receiptError: '',
        // The expense the server found that this one looks like, and the one
        // "Open" opens once this closes (system_3 #12295); twinArm (created)
        // holds when the question appeared.
        twin: null,
        openAfterClose: null,
      };
    },
    computed: {
      // The day, the amount and the payee as Save would send them.
      twinKey() {
        return [this.form.paid_on, amountValue(this.form.amount, 'money'), this.form.payee.trim()].join('|');
      },
      // "An expense of €12.99 paid to Boesner on that day is already in your
      // book." An import's payee is its reference, as its row reads it.
      twinLine() {
        const t = this.twin;
        if (!t) return '';
        const payee = (t.entry === 'manual' ? t.payee : t.reference) || '';
        return `An expense of ${formatMoney(t.amount_cents, t.currency)}${payee ? ` paid to ${payee}` : ''} on that day is already in your book.`;
      },
      editing() {
        return !!this.expense;
      },
      imported() {
        return this.editing && this.expense.entry !== 'manual';
      },
      title() {
        return this.editing ? 'Edit expense' : 'Enter expense by hand';
      },
      // In MB, the base the server's limit uses: bytes / 1,048,576.
      receiptSize() {
        if (!this.receiptFile) return '';
        const mb = this.receiptFile.size / (1024 * 1024);
        return mb < 0.05 ? 'under 0.1 MB' : `${mb.toFixed(1)} MB`;
      },
      // While a write runs, no exit closes and none asks (system_3 #11632,
      // §3.166 item 4). Before, only a create with a picked file held the
      // dialog: a close between the create and the upload would leave an
      // upload running that nobody sees fail.
      unsentBusy() {
        return this.saving || this.categoryBusy || this.removing;
      },
      sourceName() {
        if (!this.editing) return '';
        return SOURCE_LABELS[this.expense.source] || this.expense.source || 'the import';
      },
      // An import's payee is its reference, as the row's who reads it
      // (ledgerRows.js expenseParts; design_agent c66842 on system_3 #10695).
      bankPayee() {
        return this.imported ? this.expense.reference || '' : '';
      },
      // Where the payee's name came from: PayPal's file, or the bank's
      // (system_3 #12308 row 4).
      payeeFrom() {
        return this.editing && this.expense.source === 'paypal' ? 'from PayPal' : 'from the bank';
      },
      // The category the expense is saved with; '' on a new expense.
      savedCategory() {
        return this.editing ? this.expense.category || 'other' : '';
      },
      // Zir live categories (§3.161 Decision 5), then the one the expense is
      // saved with when it is not among them (removed, or the list is still
      // loading), then the field's own value: a name just added, or one the
      // list does not hold yet. The select always shows what is stored.
      categoryOptions() {
        const names = namesWithOwn(this.categories, this.savedCategory);
        const current = this.form.category;
        if (current && !names.includes(current)) names.push(current);
        return categoryOptions(names, this.categories);
      },
      // The action and the muted line under the field (expenseCategories.js).
      categoryUnder() {
        return categoryState({
          field: this.form.category,
          saved: this.savedCategory,
          categories: this.categories,
          added: this.added,
          justRemoved: this.form.category === this.justRemovedField ? this.justRemoved : '',
        });
      },
      // What the Book does with the new category in the field, or null when
      // there is none (bookSelection.js newCategoryInBook).
      bookForNew() {
        return this.categoryUnder.isNew ? newCategoryInBook(this.book) : null;
      },
      offersCountInBook() {
        return !!this.bookForNew && !this.bookForNew.counts;
      },
      categoryLine() {
        const line = this.categoryUnder.line;
        return this.offersCountInBook ? `${line} The Book (${this.bookForNew.name}) does not count it yet.` : line;
      },
      // The tick is sent only while it is offered and ticked.
      sendsCountInBook() {
        return this.sendsNewCategory && this.offersCountInBook && this.countInBook;
      },
      // Save sends the name as a new category only while the field holds it.
      sendsNewCategory() {
        return !!this.added && this.form.category === this.added;
      },
      today() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      },
    },
    watch: {
      confirmingRemove(on) {
        if (!on) this.removeArm.disarm();
      },
      // Changing the day, the amount or the payee clears the question.
      twinKey() {
        this.twin = null;
        this.twinArm.disarm();
      },
      // Choosing another category drops a name added here, and ends the
      // offer to restore one just removed; a reason under the field was
      // about the value it held.
      // A line goes when what it speaks about changes (system_3 #12298
      // ruling 4): a field's at that field's change, the footer's at any.
      'form.paid_on'() {
        this.fieldErrors.paid_on = '';
      },
      'form.amount'() {
        this.fieldErrors.amount = '';
      },
      'form.payee'() {
        this.fieldErrors.payee = '';
      },
      'form.reference'() {
        this.fieldErrors.reference = '';
      },
      'form.note'() {
        this.fieldErrors.note = '';
      },
      form: {
        deep: true,
        handler() {
          this.error = '';
        },
      },
      'form.category'(value) {
        if (this.added && value !== this.added) this.added = '';
        if (!this.added) this.countInBook = false;
        if (this.justRemoved && value !== this.justRemovedField) this.justRemoved = '';
        this.categoryError = '';
      },
      open(isOpen) {
        if (isOpen) {
          this.twin = null;
          this.twinArm.disarm();
          this.openAfterClose = null;
          this.form = this.expense ? formFrom(this.expense) : blankForm();
          this.error = '';
          this.fieldErrors = noFieldErrors();
          this.added = '';
          this.countInBook = false;
          this.justRemoved = '';
          this.justRemovedField = '';
          this.categoryError = '';
          this.confirmingRemove = false;
          this.clearReceipt();
          this.history = [];
          this.historyLoaded = false;
          this.historyError = '';
          if (this.expense) this.loadHistory(this.expense.id);
          this.takeUnsentBaseline();
        } else {
          // A history still on its way belongs to a dialog no longer open.
          this.historyRead.cancel();
        }
      },
    },
    methods: {
      writtenDay,
      formatMoney,
      // Only the newest read's answer or failure is used: one for another
      // expense, or an older read of this one, is dropped, its failure too
      // (system_3 #13701, #12320 rulings 1 and 3, review points 2 and 3).
      async loadHistory(id) {
        const current = this.historyRead.start();
        try {
          const events = await listAuditEvents('expense', id);
          if (!current()) return;
          this.history = historyLines(events, [], 'expense');
        } catch (err) {
          if (!current()) return;
          this.historyError = `The history could not be loaded: ${errorOf(err).message}`;
        } finally {
          if (current()) this.historyLoaded = true;
        }
      },
      // The add row hands over the trimmed text; nothing is sent until Save.
      addCategory(name) {
        if (name !== this.added) this.countInBook = false;
        this.added = name;
        this.form.category = name;
      },
      // Remove and Restore act at once, with no confirmation, and Cancel does
      // not undo them; neither saves the expense or closes the dialog. A
      // failure says the server's reason under the field and changes nothing
      // (§3.161 Decision 4).
      async runCategoryAction(action) {
        const category = findCategory(this.categories, action.name);
        if (!category) return;
        this.categoryBusy = true;
        this.categoryError = '';
        try {
          if (action.kind === 'remove') {
            this.$emit('category-updated', await removeExpenseCategory(category.id));
            // Not saved with it: the field goes back to the saved category
            // (Other on a new expense), and the action offers the removed one
            // back until the field changes, so a second tap undoes the remove
            // and never removes a different category.
            if (category.name !== this.savedCategory) {
              this.justRemoved = category.name;
              this.justRemovedField = this.savedCategory || 'other';
              this.form.category = this.justRemovedField;
            }
          } else {
            this.$emit('category-updated', await restoreExpenseCategory(category.id));
            if (this.justRemoved === category.name) {
              this.justRemoved = '';
              this.form.category = category.name;
            }
          }
        } catch (err) {
          this.categoryError = errorOf(err).message;
        } finally {
          this.categoryBusy = false;
        }
      },
      // A refusal of the category goes under its field, the rest under the
      // form.
      showRefusal(err, button = 'saveButton') {
        const answer = errorOf(err);
        const { field, text } = refusalOf(answer, { form: 'expense' });
        if (CATEGORY_REFUSALS.includes(answer.code) || field === 'category') {
          this.categoryError = text;
          focusAfterRefusal(this, 'category');
        } else if (ownEntry(SERVER_FIELDS, field)) {
          const own = ownEntry(SERVER_FIELDS, field);
          this.fieldErrors[own] = text;
          focusAfterRefusal(this, own);
        } else {
          this.error = text;
          focusAfterRefusal(this, button);
        }
      },
      // The client's own checks, each about one field: { field, text }, or
      // null when Save may go ahead.
      check() {
        if (this.imported) return null;
        if (!this.form.paid_on) return { field: 'paid_on', text: 'Enter the date the expense was paid.' };
        // The amount as a bank prints it (system_3 #12311): the reader's own
        // line for what is wrong, and "above zero" for nothing or 0. This
        // dialog's example stays 45,99.
        const amount = readAmount(this.form.amount, 'money', { example: '45,99' });
        if (!String(this.form.amount).trim() || amount.value === 0) return { field: 'amount', text: 'Enter an amount above zero, for example 45,99.' };
        if (amount.refusal) return { field: 'amount', text: amount.refusal };
        return null;
      },
      // Only what changed: an imported expense may change its category and
      // what it was for, a hand-entered one every field ze typed.
      editPatch() {
        const was = formFrom(this.expense);
        const now = this.form;
        const patch = {};
        if (now.category !== was.category) patch.category = now.category;
        if (patch.category && this.sendsNewCategory) patch.create_category = true;
        if (patch.create_category && this.sendsCountInBook) patch.count_in_book = true;
        if (now.note.trim() !== was.note) patch.note = now.note.trim();
        if (this.imported) return patch;
        if (now.paid_on !== was.paid_on) patch.paid_on = now.paid_on;
        const cents = amountValue(now.amount, 'money');
        if (cents !== this.expense.amount_cents) patch.amount_cents = cents;
        if (now.payee.trim() !== was.payee) patch.payee = now.payee.trim();
        if (now.reference.trim() !== was.reference) patch.reference = now.reference.trim();
        return patch;
      },
      // Esc, the scrim, the corner ✕ and Cancel all come through here, and
      // Back through the guard; each asks first when something is unsent
      // (system_3 #11632).
      onOpenChange(value) {
        if (value) return;
        this.requestClose();
      },
      closeNow() {
        this.$emit('update:open', false);
        const open = this.openAfterClose;
        this.openAfterClose = null;
        if (open) this.$emit('open-expense', open);
      },
      // "Open" is an exit like any other: with something typed it asks first.
      openTwin() {
        this.openAfterClose = this.twin;
        if (!this.requestClose() && !this.unsentAsking) this.openAfterClose = null;
      },
      // What Save would send that the server does not hold, normalised as
      // Save does it, so a field typed and put back is equal again. A new
      // expense compares with the blank form; an edit sends only its patch,
      // so an empty patch is nothing unsent. A picked receipt counts.
      unsentValue() {
        const receipt = this.receiptFile ? { name: this.receiptFile.name, size: this.receiptFile.size } : null;
        if (this.editing) return { patch: this.expense ? this.editPatch() : {}, receipt };
        const f = this.form;
        const cents = String(f.amount).trim() ? amountValue(f.amount, 'money') : null;
        return {
          paid_on: f.paid_on,
          amount: cents === null ? String(f.amount).trim() : cents,
          category: f.category,
          payee: f.payee.trim(),
          reference: f.reference.trim(),
          note: f.note.trim(),
          receipt,
        };
      },
      // "Keep editing" after an armed Remove disarms it (§3.166).
      unsentKeptEditing() {
        this.confirmingRemove = false;
        this.openAfterClose = null;
      },
      async onReceiptPicked(event) {
        const file = event.target.files[0];
        // Cleared so picking the same file again still fires `change`.
        event.target.value = '';
        if (!file) return;
        const refusal = await pickRefusal(file, 'receipt');
        // A refused pick leaves the form as it was, an earlier pick included.
        if (refusal) {
          this.receiptError = refusal;
          return;
        }
        this.receiptError = '';
        this.receiptFile = file;
      },
      clearReceipt() {
        this.receiptFile = null;
        this.receiptError = '';
      },
      async save(event) {
        // An armed press (#12313 ruling 1): a double tap on Save does not
        // also answer the question.
        if (this.twin && !this.twinArm.answers(event)) return;
        this.error = '';
        this.fieldErrors = noFieldErrors();
        const refused = this.check();
        if (refused) {
          this.fieldErrors[refused.field] = refused.text;
          focusAfterRefusal(this, refused.field);
          return;
        }
        if (this.editing) return this.saveEdit();
        this.saving = true;
        this.categoryError = '';
        const newCategory = this.sendsNewCategory;
        const countIt = this.sendsCountInBook;
        const afterSave = countIt ? this.bookForNew.afterSave : '';
        try {
          let expense;
          try {
            expense = await createManualExpense({
              paid_on: this.form.paid_on,
              amount_cents: amountValue(this.form.amount, 'money'),
              category: this.form.category,
              ...(newCategory ? { create_category: true } : {}),
              ...(countIt ? { count_in_book: true } : {}),
              payee: this.form.payee.trim(),
              reference: this.form.reference.trim(),
              note: this.form.note.trim(),
              ...(this.twin ? { confirm_duplicate: true } : {}),
            });
          } catch (err) {
            // Nothing was created, the category neither (the server saves
            // both or neither); the picked file stays picked.
            const twin = lookAlikeOf(err);
            if (twin) {
              this.twin = twin;
              this.twinArm.arm(null, { watch: false });
              return;
            }
            this.showRefusal(err);
            return;
          }
          if (newCategory) this.$emit('categories-changed');
          // The expense exists now and is kept whatever its receipt does: the
          // form never removes it again, and a second Save would make a twin.
          // So the dialog closes either way and the tab says what happened;
          // a receipt that failed is added from the expense's row.
          const outcome = { receipt: 'none', ...(afterSave ? { counted: afterSave } : {}) };
          if (this.receiptFile) {
            try {
              await uploadExpenseReceipt(expense.id, this.receiptFile);
              outcome.receipt = 'attached';
            } catch (err) {
              outcome.receipt = 'failed';
              outcome.reason = refusalOf(errorOf(err), { form: 'expense' }).text;
            }
          }
          this.saving = false;
          this.$emit('update:open', false);
          this.$emit('changed', outcome);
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
        this.categoryError = '';
        try {
          const saved = await patchExpense(this.expense.id, patch);
          if (patch.create_category) this.$emit('categories-changed');
          this.$emit('update:open', false);
          // The stored row, from the write's own answer (system_3 #12316
          // ruling 3), as the second argument.
          this.$emit('edited', this.expense, saved);
          this.$emit('changed');
        } catch (err) {
          this.showRefusal(err);
        } finally {
          this.saving = false;
        }
      },
      // Two steps: the first press arms, the second removes. A removed
      // expense waits under "Show removed rows" (§3.143 Decision 6).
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
          await removeExpense(this.expense.id);
          this.$emit('update:open', false);
          this.$emit('removed', this.expense);
          this.$emit('changed');
        } catch (err) {
          this.showRefusal(err, 'removeButton');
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

  .receipt-pick {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
  }

  /* The same small label the date field has. */
  .receipt-pick__label {
    font-size: var(--text-sm);
  }

  /* Visually hidden, still in the DOM: the button opens it, as in the
     Receipt dialog. */
  .receipt-pick__input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    overflow: hidden;
  }

  .receipt-pick__actions {
    display: flex;
    gap: var(--space-sm);
    align-items: center;
  }

  /* The name wraps and is never cut. */
  .receipt-pick__file {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .manual-form__lead,
  .manual-form__hint {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .manual-form__pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-md);
    align-items: start;
  }

  .full-select :deep(.select) {
    display: flex;
    width: 100%;
  }

  .manual-form__full {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
  }

  /* Left edge on the field's edge, like the action under "What it was
     for"; a long name wraps the label, never clips it (§3.161 Decision 3). */
  .category-field__action {
    align-self: flex-start;
    max-width: 100%;
    height: auto;
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: left;
  }

  /* The line under the field wraps too; a long name never clips. */
  .category-field .manual-form__hint {
    overflow-wrap: anywhere;
  }

  /* What the bank recorded, as plain text in two columns (§3.22: nothing
     here can be edited, so nothing looks like an input). The same layout as
     the payment dialog's (system_3 #10694). */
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

  /* The look-alike question (system_3 #12295), as in the payment dialog. */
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

  @media (max-width: 640px) {
    .manual-form__twin .manual-form__twin-line {
      flex-basis: 100%;
    }

    .manual-form__twin .manual-form__twin-open {
      min-height: 44px;
    }
  }

  .manual-form__error {
    margin: 0;
  }

  @media (max-width: 640px) {
    .manual-form__pair {
      grid-template-columns: 1fr;
    }
  }
</style>
