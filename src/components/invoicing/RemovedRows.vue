<template>
  <section
    class="removed"
    data-test="removed-view"
    aria-labelledby="removed-heading"
    :style="barShown && barHeight ? { paddingBottom: `${barHeight}px` } : null"
  >
    <div class="removed__head">
      <h3 id="removed-heading" class="removed__title">{{ title }}</h3>
      <AspButton variant="ghost" data-test="removed-back" @click="$emit('back')">Back to transactions</AspButton>
    </div>
    <p class="removed__lead">Removed transactions count nowhere: not on this list, the Book or its report. Restore brings a transaction back as it was.</p>

    <!-- The live list's toolbar (system_3 #12289 ruling 2): the selection on
         the left, the two actions on the right with a caption while nothing
         is ticked. Below 640px the actions are not here: they are a bar
         pinned to the bottom of the screen, there only while a transaction
         is ticked, as the live list's are (ruling 1, §3.159 Decision 4). It
         is teleported to <body> for the same reason as the live bar: a
         contained ancestor would pin a fixed child to itself.
         While the view holds only lines (no transaction), none of it is drawn:
         a control that cannot act is not offered. It comes back when a reread
         brings a transaction (design c83261 point 1, §3.173 Decision 13). -->
    <div v-if="realRows.length" class="removed__toolbar">
      <AspCheckbox
        :model-value="allSelected"
        :indeterminate="someSelected"
        :label="`Select all ${realRows.length} shown`"
        data-test="removed-select-all"
        @update:model-value="selectAll"
      />
      <Teleport to="body" :disabled="!narrow">
        <component
          :is="narrow ? 'AspCard' : 'div'"
          v-if="!narrow || selected.length"
          ref="bar"
          v-bind="narrow
            ? { padding: 'sm', class: 'removed-bar', 'data-test': 'removed-bar', role: 'region', 'aria-label': 'Actions for the selected removed transactions' }
            : { class: 'removed__actions' }"
        >
          <!-- In the bar its lines lead it, so they stay with the buttons
               (amendment 4; the live bar's failure line does the same). -->
          <template v-if="narrow">
            <p v-if="line" class="removed__error refusal" role="alert" data-test="removed-error">{{ line }}</p>
            <p v-if="armed" class="removed__hint" role="status" data-test="removed-purge-note">Deleted from your book; the change is kept in its history.<template v-if="purgeRowsSentence">{{ ' ' }}<span data-test="removed-purge-rows">{{ purgeRowsSentence }}</span></template></p>
          </template>
          <p v-else-if="!selected.length" class="removed__caption" data-test="removed-caption">Select a transaction to restore it or delete it for good.</p>
          <div class="removed__buttons">
            <AspButton variant="secondary" :disabled="!selected.length || !!busy" :loading="busy === 'restore'" data-test="removed-restore" @click="restore">
              Restore{{ selected.length ? ` ${selected.length}` : '' }}
            </AspButton>
            <!-- Arms first (§3.143 Decision 6), and the second press waits
                 600 ms (armedPress.js, system_3 #12313). The audit history
                 keeps the transaction, so the copy never promises erasure
                 (security c66065). -->
            <AspButton
              :variant="armed ? 'destructive' : 'ghost'"
              :disabled="!selected.length || (!!busy && busy !== 'purge')"
              :loading="busy === 'purge'"
              data-test="removed-purge"
              @click="purge"
            >
              {{ armed ? `Delete ${selected.length} transaction${selected.length === 1 ? '' : 's'} for good` : 'Delete for good' }}
            </AspButton>
          </div>
        </component>
      </Teleport>
    </div>
    <template v-if="!narrow">
      <p v-if="armed" class="removed__hint" role="status" data-test="removed-purge-note">Deleted from your book; the change is kept in its history.<template v-if="purgeRowsSentence">{{ ' ' }}<span data-test="removed-purge-rows">{{ purgeRowsSentence }}</span></template></p>
      <p v-if="line" class="removed__error refusal" role="alert" data-test="removed-error">{{ line }}</p>
    </template>

    <!-- Below 640px a removed transaction is a card, as on the live list. -->
    <ul v-if="narrow" class="removed__list" aria-label="Removed transactions">
      <template v-for="row in rows" :key="row.key">
      <!-- A restored or deleted transaction leaves its line here (system_3
           #12301 ruling 3, review point 5), with no button. -->
      <li v-if="row.line" class="removed__row removed__row--line" data-test="removed-line" :data-line-for="row.rowKey">
        <RowLine :text="row.line.text" :line-key="row.key" />
      </li>
      <li
        v-else
        class="removed__row"
        :data-test="row.direction === 'in' ? 'removed-payment-row' : 'removed-expense-row'"
        :data-txn="row.transaction_id"
      >
        <AspCheckbox
          :model-value="selected.includes(row.key)"
          :aria-label="`Select ${rowName(row)}`"
          data-test="removed-select"
          @update:model-value="toggle(row.key, $event)"
        />
        <div class="removed__body">
          <div class="removed__top">
            <span class="removed__who" data-test="row-who">{{ row.who || row.what || '—' }}</span>
            <strong class="amount" :class="row.direction === 'in' ? 'in-amount' : 'out-amount'" data-test="row-amount">{{ signedAmount(row) }}</strong>
          </div>
          <span class="muted"><span class="nowrap">{{ writtenDay(row.paid_on) }}</span> · {{ row.source }} · {{ row.categoryLabel }}</span>
          <span v-if="row.who && row.what" class="muted">{{ row.what }}</span>
          <!-- What happened to the payment (system_3 #12350 rulings 7 and
               11), without what the Book counts: a removed payment counts
               nowhere. -->
          <template v-if="row.payment">
            <span v-if="followLine(row.payment)" class="muted" data-test="payment-follow-line">{{ followLine(row.payment) }}</span>
            <span v-if="followOverLine(row.payment)" class="muted" data-test="payment-follow-over">{{ followOverLine(row.payment) }}</span>
          </template>
        </div>
      </li>
      </template>
    </ul>
    <!-- From 640px the live list's table, less its per-row controls
         (ruling 2, amendment 2): flat, newest first, category and source as
         text, no Invoice column and no "Not in the Book". -->
    <AspDataTable
      v-else
      :columns="columns"
      :rows="rows"
      row-key="key"
      density="compact"
      :caption="title"
      :full-row="isLine"
      :row-attrs="(row) => (row.line
        ? { 'data-test': 'removed-line', 'data-line-for': row.rowKey }
        : { 'data-test': row.direction === 'in' ? 'removed-payment-row' : 'removed-expense-row', 'data-txn': row.transaction_id })"
    >
      <!-- From 640px a line is one row across every column (ruling 8). -->
      <template #full-row="{ row }">
        <RowLine :text="row.line.text" :line-key="row.key" />
      </template>
      <template #cell-select="{ row }">
        <AspCheckbox
          :model-value="selected.includes(row.key)"
          :aria-label="`Select ${rowName(row)}`"
          data-test="removed-select"
          @update:model-value="toggle(row.key, $event)"
        />
      </template>
      <template #cell-paid_on="{ row }">
        <span class="nowrap">{{ writtenDay(row.paid_on) }}</span>
      </template>
      <template #cell-who="{ row }">
        <span class="who-what"><span data-test="row-who">{{ row.who || row.what || '—' }}</span><template
          v-if="row.who && row.what"
        >{{ ' · ' }}<span data-test="row-what">{{ row.what }}</span></template></span>
        <template v-if="row.payment">
          <span v-if="followLine(row.payment)" class="muted follow-line" data-test="payment-follow-line">{{ followLine(row.payment) }}</span>
          <span v-if="followOverLine(row.payment)" class="muted follow-line" data-test="payment-follow-over">{{ followOverLine(row.payment) }}</span>
        </template>
      </template>
      <template #cell-category="{ row }">
        <span data-test="row-category">{{ row.categoryLabel }}</span>
      </template>
      <template #cell-source="{ row }">
        <span data-test="row-source">{{ row.source }}</span>
      </template>
      <template #cell-amount="{ row }">
        <span class="nowrap amount" :class="row.direction === 'in' ? 'in-amount' : 'out-amount'" data-test="row-amount">{{ signedAmount(row) }}</span>
      </template>
    </AspDataTable>
  </section>
</template>

<script>
  import { AspButton, AspCard, AspCheckbox, AspDataTable } from '@aspirant/design-system';
  import { errorOf, formatMoney, rowAction, writtenDay } from './api.js';
  import { rowName, transactionRows } from './ledgerRows.js';
  import { overLine, paymentLine } from './refundRows.js';
  import { refusalOf } from './refusals.js';
  import RowLine from './RowLine.vue';
  import { ArmedPress } from './armedPress.js';
  import { DELETED_FOR_GOOD, isLine, lineRow, restoredText, withLines } from './rowLines.js';

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // The removed view of Transactions (§3.143 Decision 6, system_3 #10633):
  // the transactions ze removed, as the live list shows them (#12289), with
  // Restore and an armed Delete for good. The selection is keyed by row.key
  // ("p<id>" / "e<id>"), since payment and expense ids share one number space
  // (security, c66333).
  export default {
    name: 'RemovedRows',
    components: { AspButton, AspCard, AspCheckbox, AspDataTable, RowLine },
    props: {
      payments: { type: Array, default: () => [] },
      expenses: { type: Array, default: () => [] },
      // 'all', or 'out' when opened from an expense clause on an import line.
      direction: { type: String, default: 'all' },
      // Zir expense categories, for how a category is shown (system_3 #12288).
      categories: { type: Array, default: () => [] },
      // The live list's own width query, (max-width: 640px), so the two
      // views never differ at one width.
      narrow: { type: Boolean, default: false },
      // Each payment's stored refund and reversal rows, by its id
      // (system_3 #12350); empty until they are read.
      followers: { type: Map, default: () => new Map() },
    },
    // `settled`: the keys the server accepted, which leave the view at once,
    // whether or not the reread that follows goes through. `empty`: the view
    // holds no transaction and no line, so it closes (amendment 1). A line
    // an act left here (#12301) keeps it open until Back.
    emits: ['back', 'changed', 'settled', 'empty'],
    data() {
      return {
        selected: [],
        armed: false,
        busy: '',
        // The outcome of a refused action (ruling 5, amendment 5).
        line: '',
        // The lines a restore or a delete left in their rows' places
        // (#12301 ruling 3), until the view is left.
        lines: [],
        barHeight: 0,
        barObserver: null,
        columns: [
          { key: 'select', label: '', sortable: false, width: '2.5rem', role: 'select' },
          { key: 'paid_on', label: 'Date paid', sortable: false, width: '7.5rem' },
          { key: 'who', label: 'Who and what for', sortable: false, role: 'identity' },
          { key: 'category', label: 'Category', sortable: false, width: '12.75rem' },
          { key: 'source', label: 'Source', sortable: false, width: '7rem' },
          { key: 'amount', label: 'Amount', align: 'right', sortable: false, width: '8rem', role: 'figure' },
        ],
      };
    },
    computed: {
      // Newest first (transactionRows), flat.
      realRows() {
        const rows = transactionRows(this.payments, this.expenses, this.categories);
        return this.direction === 'all' ? rows : rows.filter((r) => r.direction === this.direction);
      },
      // The transactions with the lines acts left, each in its row's place.
      // A line is never counted or ticked (#12301 review point 2).
      rows() {
        return withLines(this.realRows, this.lines);
      },
      title() {
        return { in: 'Removed payments', out: 'Removed expenses' }[this.direction] || 'Removed transactions';
      },
      allSelected() {
        return this.realRows.length > 0 && this.realRows.every((r) => this.selected.includes(r.key));
      },
      someSelected() {
        return !this.allSelected && this.realRows.some((r) => this.selected.includes(r.key));
      },
      barShown() {
        return this.narrow && this.selected.length > 0;
      },
      // The armed Delete for good says what happens to the rows of the
      // payments it deletes (system_3 #12350 ruling 11).
      purgeRowsSentence() {
        const rows = this.realRows.filter((r) => this.selected.includes(r.key));
        if (!rows.some((r) => r.payment && this.followers.has(r.payment.id))) return '';
        return rows.length === 1
          ? 'Its refunds and reversals are deleted with it. They come back if you enter the payment by hand with its PayPal transaction id as the reference and import the PayPal file again.'
          : 'Refunds and reversals of these payments are deleted with them. They come back if you enter a payment by hand with its PayPal transaction id as the reference and import the PayPal file again.';
      },
      // Nothing left to show: no transaction of this view's kind, no line.
      isEmpty() {
        return !this.realRows.length && !this.line && !this.lines.length;
      },
    },
    created() {
      this.purgeArm = new ArmedPress(() => (this.armed = false));
    },
    watch: {
      armed(on) {
        if (!on) this.purgeArm.disarm();
      },
      // A row that left the view (restored, deleted, refetched) leaves the selection.
      realRows(rows) {
        const keys = new Set(rows.map((r) => r.key));
        const kept = this.selected.filter((k) => keys.has(k));
        if (kept.length !== this.selected.length) this.selected = kept;
        if (!this.selected.length) this.armed = false;
      },
      selected() {
        this.armed = false;
      },
      isEmpty: {
        immediate: true,
        handler(empty) {
          if (empty) this.$emit('empty');
        },
      },
      barShown(shown) {
        this.watchBar(shown);
      },
    },
    beforeUnmount() {
      this.purgeArm.disarm();
      this.watchBar(false);
    },
    methods: {
      followLine(p) {
        const rows = this.followers.get(p.id);
        return rows ? paymentLine(p, rows) : '';
      },
      followOverLine(p) {
        const rows = this.followers.get(p.id);
        return rows ? overLine(p, rows, false) : '';
      },
      writtenDay,
      rowName,
      isLine,
      signedAmount(row) {
        const amount = formatMoney(row.amount_cents, row.currency);
        return row.direction === 'out' ? `-${amount}` : amount;
      },
      toggle(key, on) {
        this.selected = on ? [...new Set([...this.selected, key])] : this.selected.filter((k) => k !== key);
      },
      selectAll(on) {
        this.selected = on ? this.realRows.map((r) => r.key) : [];
      },
      // One call per kind, payments first, each all or nothing on the
      // server. A refusal says which half went through, in the live list's
      // form (ruling 5, amendment 5); the transactions it kept stay ticked.
      async act(action) {
        const picked = (dir) => this.realRows.filter((r) => r.direction === dir && this.selected.includes(r.key));
        const payments = picked('in');
        const expenses = picked('out');
        const done = action === 'restore' ? 'restored' : 'deleted for good';
        const none = action === 'restore' ? 'Nothing was restored' : 'Nothing was deleted';
        this.busy = action;
        this.line = '';
        const accepted = [];
        try {
          if (payments.length) {
            await rowAction('payments', action, payments.map((r) => r.id));
            accepted.push(...payments.map((r) => r.key));
          }
          if (expenses.length) {
            await rowAction('expenses', action, expenses.map((r) => r.id));
            accepted.push(...expenses.map((r) => r.key));
          }
          this.selected = [];
        } catch (err) {
          const reason = refusalOf(errorOf(err), { form: 'removed' }).text;
          if (accepted.length) {
            this.selected = expenses.map((r) => r.key);
            this.line = `${plural(payments.length, 'payment')} ${done}; ${plural(expenses.length, 'expense')} kept: ${reason}`;
          } else {
            this.line = `${none}: ${reason}`;
          }
        } finally {
          this.busy = '';
          this.armed = false;
          if (accepted.length) {
            this.leaveLines([...payments, ...expenses].filter((r) => accepted.includes(r.key)), action);
            this.$emit('settled', accepted);
          }
          this.$emit('changed');
        }
      },
      // Each transaction an act went through for leaves its line, and focus
      // goes to the first (#12301 ruling 3, review points 1 and 5). After a
      // partial refusal the refusal line still says what was kept.
      leaveLines(rows, action) {
        const kind = action === 'restore' ? 'restored' : 'deleted';
        const made = rows.map((r) => lineRow(r, { kind, text: kind === 'restored' ? restoredText(r) : DELETED_FOR_GOOD }));
        const keys = new Set(rows.map((r) => r.key));
        this.lines = [...this.lines.filter((l) => !keys.has(l.rowKey)), ...made];
        const first = made[0].key;
        this.$nextTick(() => {
          const el = this.$el.querySelector(`[data-line-key="${first}"]`);
          if (el) el.focus();
        });
      },
      restore() {
        return this.act('restore');
      },
      purge(event) {
        if (!this.armed) {
          this.armed = true;
          this.purgeArm.arm(event);
          return;
        }
        if (!this.purgeArm.answers(event)) return;
        this.purgeArm.disarm();
        return this.act('purge');
      },
      // Keeps `barHeight` equal to the bar's rendered height while it shows,
      // so the last card is never under the bar (as the live list's).
      watchBar(shown) {
        if (this.barObserver) {
          this.barObserver.disconnect();
          this.barObserver = null;
        }
        if (!shown) {
          this.barHeight = 0;
          return;
        }
        this.$nextTick(() => {
          const bar = this.$refs.bar;
          const el = bar && (bar.$el || bar);
          if (!el || !el.getBoundingClientRect) return;
          const measure = () => {
            this.barHeight = Math.ceil(el.getBoundingClientRect().height);
          };
          measure();
          if (typeof ResizeObserver !== 'undefined') {
            this.barObserver = new ResizeObserver(measure);
            this.barObserver.observe(el);
          }
        });
      },
    },
  };
</script>

<style scoped>
  .removed {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .removed__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }

  .removed__title {
    margin: 0;
    font-size: var(--text-lg, 1.125rem);
  }

  .removed__lead,
  .removed__hint {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
  }

  .removed__error {
    margin: 0;
  }

  /* The live list's toolbar: the selection left, the actions right. */
  .removed__toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }

  .removed__actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-sm);
    flex-wrap: wrap;
    margin-left: auto;
  }

  .removed__caption {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
  }

  .removed__buttons {
    display: flex;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }

  /* Below 640px: the bar pinned to the bottom of the screen, as the live
     list's (§3.157 Decision 2): the card's surface and ink, a top edge only,
     room for the phone's home indicator. Teleported to <body>, so these rules
     reach it by its class alone. */
  .removed-bar {
    position: fixed;
    right: 0;
    bottom: 0;
    left: 0;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding-bottom: calc(var(--space-sm) + env(safe-area-inset-bottom));
  }

  .removed-bar.removed-bar {
    border-width: 1px 0 0;
    border-radius: 0;
  }

  .removed-bar .removed__hint,
  .removed-bar .removed__error {
    text-align: left;
  }

  .removed-bar .removed__buttons {
    gap: var(--space-xs);
  }

  .removed-bar .removed__buttons > :deep(.btn) {
    flex: 1 1 0;
    min-width: 0;
  }

  .who-what {
    overflow-wrap: anywhere;
  }

  .removed__list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .removed__row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-sm);
    border: 1px solid var(--border-subtle, currentColor);
    border-radius: var(--radius-lg);
    padding: var(--space-sm) var(--space-md);
  }

  .removed__body {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    min-width: 0;
    flex: 1;
  }

  .removed__top {
    display: flex;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .removed__who {
    overflow-wrap: anywhere;
  }

  .muted {
    color: var(--text-muted);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .nowrap {
    white-space: nowrap;
  }

  .amount {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* §3.140 Decision 2: the Book's ink, as on the main list. */
  .in-amount {
    color: var(--text-body);
  }

  .out-amount {
    color: var(--feedback-error-text);
  }

  /* Below 640px the bare tick box has a 44x44 hit area (system_3 #12287
     ruling 8, as the Invoices card's): its label grows to 44px, the box drawn
     where it was, and negative margins give the row back all but 8px of it.
     The area reaches from the row's padding edge above the box to 14px left
     of it, and ends 6px into the gap before the text, which moves 8px right,
     so a tap on the text is still the text's. */
  @media (max-width: 640px) {
    .removed__row > :deep(.checkbox) {
      flex: none;
      box-sizing: border-box;
      width: 44px;
      height: 44px;
      align-items: flex-start;
      justify-content: center;
      padding-top: var(--space-sm);
      margin: calc(-1 * var(--space-sm)) -6px calc(var(--space-sm) - 28px) -14px;
    }
  }

  /* Ruling 7's lines on a removed payment (system_3 #12350). */
  .follow-line {
    display: block;
    margin-top: var(--space-2xs);
    overflow-wrap: anywhere;
  }
</style>
