<template>
  <!-- After a PayPal import (system_3 #10438): the payments are already in;
       the file's outgoing payments were not stored, and are offered here as
       work expenses. Only the ticked ones are added, each with its category. -->
  <!-- Every exit asks first when a tick or a category was changed (system_3
       #11671, §3.166; A1's guard). `done` is emitted on every close. -->
  <AspModal :open="open" title="Add PayPal expenses" size="md" @update:open="onOpenChange">
    <div class="ppx" data-test="paypal-expenses-review">
      <p class="ppx__lead">
        Your PayPal payments are imported. The file also lists payments you made: add the ones that were for your work. To add them later, import this file again.
      </p>
      <ExpenseCandidatesSection
        :items="items"
        :categories="categories"
        :category-list="categoryList"
        :disabled="confirming"
        @update:checked="setChecked"
        @update:category="setCategory"
      />
      <p v-if="error" class="ppx__error" role="alert" data-test="paypal-expenses-error">{{ error }}</p>
    </div>
    <template #footer>
      <div class="ppx-footer">
        <UnsentAsk v-if="unsentAsking" @keep="keepEditing" @discard="discardUnsent" />
        <ModalActions v-else>
          <AspButton variant="secondary" :disabled="confirming" data-test="paypal-expenses-cancel" @click="onOpenChange(false)">Not now</AspButton>
          <AspButton :loading="confirming" :disabled="ticked.length === 0" data-test="paypal-expenses-confirm" @click="confirm">
            {{ confirmLabel }}
          </AspButton>
        </ModalActions>
        <p v-if="ticked.length === 0 && !unsentAsking" class="ppx-footer__note" data-test="paypal-expenses-tick-hint">
          Select at least one payment to add it as an expense.
        </p>
      </div>
    </template>
  </AspModal>
</template>

<script>
  import { AspButton, AspModal } from '@aspirant/design-system';
  import ExpenseCandidatesSection from './ExpenseCandidatesSection.vue';
  import ModalActions from './ModalActions.vue';
  import UnsentAsk from './UnsentAsk.vue';
  import { unsentGuard } from './unsentGuard.js';
  import { confirmPayPalExpenses, errorOf, listExpenseCategories } from './api.js';
  import { latestRead } from './latestRead.js';
  import { liveNames } from './expenseCategories.js';
  import { refusalOf, reviewRowName } from './refusals.js';

  // Every book has this category (the server seeds it): the default, and the
  // fallback when the list cannot be read.
  const EXPENSE_CATEGORY_DEFAULT = 'other';

  export default {
    name: 'PayPalExpensesDialog',
    components: { AspButton, AspModal, ExpenseCandidatesSection, ModalActions, UnsentAsk },
    mixins: [unsentGuard],
    props: {
      open: { type: Boolean, default: false },
      // The import response's expense_candidates (server PR 178).
      candidates: { type: Array, default: () => [] },
    },
    emits: ['update:open', 'done'],
    data() {
      return { state: {}, categories: [EXPENSE_CATEGORY_DEFAULT], categoryList: [], confirming: false, error: '' };
    },
    computed: {
      // While the confirm is in flight no exit closes the dialog and none
      // asks (§3.166 Decision 4); the shared guard reads this (system_3
      // #12322 ruling 2).
      unsentBusy() {
        return this.confirming;
      },
      items() {
        return this.candidates.map((row, i) => ({ key: String(i), row, ...this.stateOf(i) }));
      },
      ticked() {
        return this.candidates
          .map((row, i) => ({ row, ...this.stateOf(i) }))
          .filter(({ row, checked }) => checked && !row.already_imported)
          .map(({ row, category }) => ({
            transaction_id: row.transaction_id,
            paid_on: row.paid_on,
            currency: row.currency,
            amount_cents: row.amount_cents,
            payee_name: row.payee_name,
            note: row.note,
            category,
          }));
      },
      confirmLabel() {
        const n = this.ticked.length;
        return `Add ${n} expense${n === 1 ? '' : 's'}`;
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
      // A new import starts from the defaults: every payment unticked (most
      // PayPal spending is not work), in the catch-all category.
      candidates: {
        immediate: true,
        handler() {
          const state = {};
          this.candidates.forEach((_, i) => {
            state[String(i)] = { checked: false, category: EXPENSE_CATEGORY_DEFAULT };
          });
          this.state = state;
          this.error = '';
          // Every payment unticked is the baseline (system_3 #11671).
          this.takeUnsentBaseline();
        },
      },
      // The category list is read when the review opens, not for an import
      // that offers nothing new.
      open(isOpen) {
        if (isOpen) {
          this.loadCategories();
          // Opened again on the same payments: where it starts.
          this.takeUnsentBaseline();
        }
      },
    },
    methods: {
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
          this.categories = [EXPENSE_CATEGORY_DEFAULT];
        }
      },
      stateOf(i) {
        return this.state[String(i)] || { checked: false, category: EXPENSE_CATEGORY_DEFAULT };
      },
      setChecked(key, on) {
        this.state = { ...this.state, [key]: { ...this.state[key], checked: on } };
      },
      setCategory(key, category) {
        this.state = { ...this.state, [key]: { ...this.state[key], category } };
      },
      // Dismissing adds nothing; the payments are in either way. Nothing on
      // the page reopens the review: importing the same file again offers
      // the rows not yet in the book (the lead says so).
      close(value) {
        if (this.confirming || value) return;
        this.$emit('done', { confirmed: 0, duplicates: 0 });
        this.$emit('update:open', false);
      },
      // Esc, the scrim, the corner ✕, Not now, and Back: each asks first when
      // a tick or a category was changed (§3.166).
      onOpenChange(value) {
        if (value) return;
        this.requestClose();
      },
      // The close it always had: `done` with nothing added, then closed.
      closeNow() {
        this.close(false);
      },
      unsentValue() {
        return Object.fromEntries(Object.entries(this.state).map(([k, v]) => [k, [!!v.checked, v.category]]));
      },
      async confirm() {
        const rows = this.ticked;
        if (!rows.length) return;
        this.confirming = true;
        this.error = '';
        try {
          const result = await confirmPayPalExpenses(rows);
          this.confirming = false;
          this.$emit('done', result);
          this.$emit('update:open', false);
        } catch (err) {
          // A refused row is named by its payee and day (system_3 #12300).
          const answer = errorOf(err);
          this.error = refusalOf(answer, { form: 'paypal', rowName: reviewRowName(rows, answer.item, (row) => row.payee_name) }).text;
          this.confirming = false;
        }
      },
    },
  };
</script>

<style scoped>
  .ppx {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .ppx__lead {
    margin: 0;
  }

  /* AspModal's panel is --surface-card, a dark setter in both themes:
     --feedback-error measures under 4.5:1 on it (system_3 #10438 design ack
     c64136, §3 P20). */
  .ppx__error {
    margin: 0;
    color: var(--feedback-error-text-on-dark);
  }

  .ppx-footer {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    width: 100%;
  }

  .ppx-footer__note {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
    text-align: right;
  }

  @media (max-width: 640px) {
    .ppx-footer__note {
      text-align: left;
    }
  }
</style>
