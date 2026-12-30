<template>
  <section class="book-panel" data-test="book-panel" data-armed-scope>
    <!-- No head row: the Book has no ways in ("Enter expense by hand" sits
         on Transactions, §3.143 Decision 2), and its one export is the last
         part of the tab (§3.159 Decisions 1 and 2, system_3 #11500). -->
    <h2 class="visually-hidden">Book</h2>

    <!-- A list that has not arrived is not an empty list (system_3 #12316
         ruling 1): while the expenses have never loaded in this visit the
         Book shows no totals, rows, chart or export, only this, in the form
         the Book has when the selection cannot be read. -->
    <p v-if="expensesUnread" class="error refusal unread" role="alert" data-test="book-expenses-unread">
      <!-- Both reads missing are one fault on one panel, so one line, and
           its Try again retries both (design c90729 on system_3 #13055). -->
      <span>{{ refundRowsUnread ? BOTH_UNREAD : 'The Book could not be loaded: your expenses did not arrive.' }}</span>
      {{ ' ' }}<AspButton variant="secondary" size="sm" data-test="book-expenses-retry" @click="$emit('retry')">Try again</AspButton>
    </p>
    <!-- The same for the refund and reversal rows (system_3 #13055, design
         c90729): without them a month with a refund shows too much In or too
         little Out, and the PDF made from the page would print it. Once they
         have arrived, a failed refresh is the stale case instead (#12316
         Decision 20): the page stays and the exports wait. -->
    <p v-else-if="refundRowsUnread" class="error refusal unread" role="alert" data-test="book-rows-unread">
      <span>{{ ROWS_UNREAD }}</span>
      {{ ' ' }}<AspButton variant="secondary" size="sm" data-test="book-rows-retry" @click="$emit('retry')">Try again</AspButton>
    </p>

    <template v-else>

    <p v-if="rowError" class="error refusal" role="alert" data-test="book-error">{{ rowError }}</p>
    <p v-if="bookError" class="error refusal" role="alert" data-test="book-selection-error">{{ bookError }}</p>

    <!-- The totals lead (system_3 #12283 ruling 1, S2: the answer is the
         biggest and boldest thing on the page). The period line heads the
         tab (UX walk AM6, system_3 #11023): "what did I earn this quarter,
         and this year?" was three month sums added by hand, or the CSV. Same
         counted rows, same sum, same inks as a month head. A period sum, not
         the running total report 886 §2 rules out. Where the table renders,
         In, Out and Result stand in three columns over the table's In, Out
         and last columns; where the list is cards, each period is its label
         line and its figures line (rulings 2 and 3, after review 6). -->
    <section v-if="book && rows.length" class="period" aria-label="This quarter and the year so far" data-test="book-period">
      <p v-for="p in periods" :key="p.key" class="period__line" :data-test="`book-period-${p.key}`">
        <span class="period__label">{{ p.label }}</span>
        <span class="month__totals period__totals">
          <span class="in-amount" data-test="total-in">In {{ formatMoney(p.inCents) }}</span>
          <span class="out-amount" data-test="total-out">Out {{ formatMoney(p.outCents) }}</span>
          <span class="result" :class="{ negative: p.resultCents < 0 }" data-test="total-result">Result {{ formatSignedMoney(p.resultCents) }}</span>
        </span>
      </p>
    </section>

    <!-- §3.143 Decisions 7 and 8 as #12283 amends them (after review 3):
         the totals, then what counts with "Review them", muted and small,
         then where to change it. -->
    <section v-if="book" class="counting" aria-label="What the Book counts" data-test="book-counting">
      <!-- The muted ink is on the spans, not the line: a ghost button's ink is
           mixed into currentColor, so inside a muted line "Review them" took
           its 88% alpha and measured 4.06:1 on the light page (system_3
           #12299 ruling 5; REVIEW4 finding 3). -->
      <p class="counting__line">
        <span class="muted" data-test="book-counting-line">{{ tabSentence }}</span>
        <!-- The Book counts the fees taken from the counted payments (system_3
             #12411 ruling 7): said second, while a fee is counted, so "those
             payments" are the ones the first sentence names, and an Out row
             under "…, and no expenses." does not contradict it. -->
        <template v-if="feesCounted">{{ ' ' }}<span class="muted" data-test="book-fees-sentence">{{ FEES_SENTENCE }}</span></template>
        <!-- A total never adds two currencies: rows in another currency are
             listed but not counted, and this says how many (system_3 #12258,
             design ack c76261). -->
        <template v-if="notCountedSentence">{{ ' ' }}<span class="muted" data-test="book-not-counted">{{ notCountedSentence }}</span></template>
        <template v-if="uncountedUncategorised">
          {{ ' ' }}<span class="muted" data-test="book-uncategorised">{{ uncategorisedSentence }}</span>
          {{ ' ' }}<AspButton variant="ghost" size="sm" data-test="book-review-uncategorised" @click="$emit('review-uncategorised')">Review them</AspButton>
        </template>
      </p>
      <details class="change" data-test="book-change" @toggle="onChangeToggle">
        <summary class="fold-summary" data-test="book-change-summary">Change what counts</summary>
        <div class="change__body">
          <!-- Reset is a named button (system_3 #12283 ruling 5, after review
               5): the select's current entry stays as a disabled option, and
               it lists the presets ze can switch to. A Custom selection has
               no preset to go back to. -->
          <div class="change__preset">
            <div class="full-select">
              <AspSelect
                :model-value="selection.preset"
                :options="presetOptions"
                label="Preset"
                :disabled="saving"
                data-test="book-preset"
                @update:model-value="choosePreset"
              />
            </div>
            <AspButton v-if="resetTo" variant="link" :disabled="saving" data-test="book-preset-reset" @click="choosePreset(resetTo.id)">
              Reset to {{ resetTo.name }}
            </AspButton>
          </div>
          <fieldset class="ticks" data-test="book-ticks-in">
            <legend>In</legend>
            <AspCheckbox
              v-for="c in incomeChoices"
              :key="c.value"
              :label="c.label"
              :model-value="selection.income.includes(c.value)"
              :disabled="ticksLocked"
              :data-test="`book-tick-in-${c.value}`"
              @update:model-value="tickIncome(c.value, $event)"
            />
            <p class="muted ticks__note" data-test="book-ticks-in-note">A refund or reversal counts when its payment does.</p>
          </fieldset>
          <fieldset class="ticks" data-test="book-ticks-out">
            <legend>Out</legend>
            <AspCheckbox
              v-for="n in expenseChoices"
              :key="n"
              :label="categoryDisplay(n, expenseCategories)"
              :model-value="selection.expense_all || selection.expense.includes(n)"
              :disabled="ticksLocked"
              data-test="book-tick-out"
              :data-category="n"
              @update:model-value="tickExpense(n, $event)"
            />
            <p v-if="categoriesError" class="error refusal" role="alert">{{ categoriesError }}</p>
            <p class="muted ticks__note">Private expenses never count.</p>
          </fieldset>
          <div class="change__actions">
            <AspButton variant="secondary" size="sm" :disabled="ticksLocked" data-test="book-save-preset" @click="openSavePreset">Save as preset…</AspButton>
            <!-- Shown for zir own preset; there is nothing to update until a tick changes. -->
            <AspButton
              v-if="ownPreset"
              variant="secondary"
              size="sm"
              :disabled="ticksLocked || !selection.changed"
              data-test="book-update-preset"
              @click="updatePreset"
            >
              Update “{{ ownPreset.name }}”
            </AspButton>
            <!-- Arms first, as Remove does (§3.143 Decision 8), and the second
                 press waits 600 ms (armedPress.js, system_3 #12313). Work
                 only has none. -->
            <AspButton v-if="ownPreset" variant="ghost" size="sm" :disabled="saving" data-test="book-delete-preset" @click="deletePreset">
              {{ confirmingDelete ? `Delete “${ownPreset.name}”` : 'Delete preset' }}
            </AspButton>
          </div>
          <p v-if="selectionError" class="error refusal" role="alert" data-test="book-selection-write-error">{{ selectionError }}</p>
          <p v-if="presetHalfSaved" class="muted" role="status" data-test="book-preset-half-saved">
            The preset “{{ presetHalfSaved }}” was saved, but the Book is not counting by it yet. Choose it in the Preset list.
          </p>
        </div>
      </details>
    </section>

    <!-- Two empty states (system_3 #12283 ruling 6, after review 4): with
         no box ticked it says where to tick; otherwise §3.143 Decision 7's. -->
    <AspEmptyState
      v-if="book && rows.length === 0"
      :heading="nothingTicked ? 'Nothing is counted' : 'Nothing counted yet'"
      :message="nothingTicked ? 'Select a category under Change what counts.' : 'Payments and expenses in the categories you count appear here, by month.'"
      data-test="book-empty"
    />

    <template v-else-if="book">
      <!-- §3.145: months newest first, each a fold. The summary is the month
           line, so a folded month still shows its In, Out and Result
           (Decision 4: the month's totals are its glance, and never fold).
           A month with no entries is its head alone, saying so, with no fold
           to open (#11023). -->
      <template v-for="month in months" :key="month.key">
      <div v-if="month.empty" class="month month--empty" data-test="book-month-empty" :data-group="month.key">
        <div class="month__head month__head--empty">
          <h3 class="month__label">{{ month.label }}</h3>
          <span class="muted">No entries</span>
        </div>
      </div>
      <details
        v-else
        class="month"
        :open="openKeys.has(month.key)"
        data-test="book-month"
        :data-group="month.key"
        @toggle="onMonthToggle(month.key, $event)"
      >
        <summary class="fold-summary month__head" data-test="month-head">
          <h3 class="month__label">{{ month.label }}</h3>
          <span class="month__totals">
            <span class="in-amount" data-test="total-in">In {{ formatMoney(month.inCents) }}</span>
            <span class="out-amount" data-test="total-out">Out {{ formatMoney(month.outCents) }}</span>
            <span class="result" :class="{ negative: month.resultCents < 0 }" data-test="total-result">Result {{ formatSignedMoney(month.resultCents) }}</span>
          </span>
        </summary>

        <template v-if="narrow">
          <ul class="book-cards" aria-label="Book entries">
            <template v-for="row in month.rows" :key="row.key">
            <!-- A month's fee row (system_3 #12411 ruling 5): the card's own
                 lines, with no door. It is not a button and a tap opens
                 nothing; each payment's fee is in its own dialog. -->
            <li
              v-if="row.type === 'fee'"
              class="book-card"
              data-test="book-row"
              data-type="fee"
              :data-row-key="row.key"
            >
              <div class="card-body" data-test="card-body">
                <div class="book-card__top">
                  <span class="book-card__who" data-test="book-card-who">{{ row.who }}</span>
                  <strong class="nowrap amount out-amount">{{ formatSignedMoney(-row.amount_cents, row.currency) }}</strong>
                </div>
                <span class="muted card-text" data-test="book-card-date-line"><span class="nowrap">{{ writtenMonth(row.paid_on) }}</span></span>
                <span class="book-card__what" data-test="book-card-what">{{ row.what }}</span>
                <span class="muted card-text" data-test="book-card-category">{{ row.categoryLabel }}</span>
              </div>
            </li>
            <li
              v-else
              class="book-card book-card--tap"
              data-test="book-row"
              :data-type="row.type"
              :data-row-key="row.key"
              @click="onCardTap(row, $event)"
            >
              <!-- The card's body is its button: its text, named for what it
                   opens, reachable by keyboard and announced by a screen
                   reader (system_3 #11661, design ruling c72063 on #11022).
                   Receipt follows it. -->
              <button type="button" class="card-body" :aria-label="cardBodyName(row)" data-test="card-body" @click="openEdit(row)">
              <!-- One anatomy with Transactions' card (system_3 #12287,
                   §3.145 Decision 1): who and amount; date · source and the
                   door word; what it was for; the category, then the client
                   only when it is not the payer (§3.142 Decision 4) or is
                   missing. An expense prints no client. The issued invoice
                   stays last (§3.140 Decision 1 as amended by #11509). -->
              <div class="book-card__top">
                <span class="book-card__who" data-test="book-card-who">{{ row.who || row.what || '—' }}</span>
                <strong class="nowrap amount" :class="row.type === 'in' ? 'in-amount' : 'out-amount'">
                  {{ row.type === 'in' ? formatMoney(row.amount_cents, row.currency) : formatSignedMoney(-row.amount_cents, row.currency) }}
                </strong>
              </div>
              <!-- The card says at rest that it opens (system_3 #11022, UX walk
                 AM5; design ack c72063): the door word, muted, at the right of
                 line 2 on Transactions and the Book (#12287). It is part of the
                 card's one tap, not a second door (§3.159 Decision 3); a screen
                 reader and a keyboard are #11661's. -->
              <span class="card-line">
                <span class="muted card-text" data-test="book-card-date-line"><span class="nowrap">{{ writtenDay(row.paid_on) }}</span> · {{ row.source }}</span>
                <span class="muted card-door" aria-hidden="true" data-test="card-door">{{ doorWord(row) }}</span>
              </span>
              <span v-if="row.who && row.what" class="book-card__what" data-test="book-card-what">{{ row.what }}</span>
              <span class="muted card-text dot-join" data-test="book-card-category"><span class="dot-join__line"><span>{{ row.categoryLabel }}</span><span
                v-if="row.type === 'in' && row.payment && cardClient(row.payment) !== null"
              ><span class="dot-join__sep"> · </span><span data-test="book-card-client">{{ cardClient(row.payment) }}</span></span></span></span>
              <span v-if="row.issuedInvoice && row.issuedInvoice.line" class="muted card-text" data-test="book-row-invoice">{{ row.issuedInvoice.line }}</span>
              <span v-if="!row.counted" class="muted card-text" data-test="book-row-not-counted">{{ NOT_COUNTED_ROW }}</span>
              </button>
              <div v-if="row.expense" class="book-card__expense-actions">
                <AspButton variant="ghost" size="sm" data-test="book-expense-receipt" @click="openReceipt(row)">
                  {{ receiptLabel(row) }}
                </AspButton>
              </div>
            </li>
            </template>
          </ul>
        </template>
        <AspDataTable
          v-else
          :columns="columns"
          :rows="month.rows"
          row-key="key"
          density="compact"
          :caption="`Book entries for ${month.label}`"
          :row-attrs="(row) => ({ 'data-test': 'book-row', 'data-type': row.type, 'data-row-key': row.key })"
        >
          <template #cell-paid_on="{ row }"><span class="nowrap">{{ row.type === 'fee' ? writtenMonth(row.paid_on) : writtenDay(row.paid_on) }}</span></template>
          <template #cell-description="{ row }">
            <!-- Who and what are two facts of a dot-join, as on Transactions
                 (system_3 #14406): a break between them hides the dot. -->
            <span class="description dot-join" data-test="book-row-description"><span class="dot-join__line"><span v-if="row.who">{{ row.who }}</span><span
              v-if="row.what"
            ><span v-if="row.who" class="dot-join__sep"> · </span><span :class="{ muted: !!row.who }" data-test="book-row-what">{{ row.what }}</span></span><span
              v-if="!row.who && !row.what"
            >—</span></span></span>
            <span v-if="!row.counted" class="muted not-counted" data-test="book-row-not-counted">{{ NOT_COUNTED_ROW }}</span>
          </template>
          <template #cell-category="{ row }"><span class="muted">{{ row.categoryLabel }}</span></template>
          <template #cell-invoice="{ row }">
            <span v-if="row.issuedInvoice && row.issuedInvoice.number" class="invoice-number" data-test="book-row-invoice">{{ row.issuedInvoice.number }}</span>
          </template>
          <template #cell-in="{ row }">
            <span v-if="row.type === 'in'" class="nowrap in-amount">{{ formatMoney(row.amount_cents, row.currency) }}</span>
          </template>
          <template #cell-out="{ row }">
            <span v-if="row.type === 'out' || row.type === 'fee'" class="nowrap out-amount">{{ formatSignedMoney(-row.amount_cents, row.currency) }}</span>
          </template>
          <!-- The row's door, in the last column on every tab (§3.159
               Decision 3, system_3 #11501; #11497 item 7, operator c70806 on
               #10985: "all the way to the right"). It opens the same edit
               dialog as on Transactions (§3.143 Decision 7, system_3 #10729);
               removing lives in the dialog. An expense's Receipt sits left
               of it, so the Out column holds the amount alone. -->
          <template #cell-actions="{ row }">
            <!-- A fee row has no door and no Receipt (#12411 ruling 5). -->
            <span v-if="row.type !== 'fee'" class="row-actions">
              <AspButton v-if="row.expense" variant="secondary" size="sm" data-test="book-expense-receipt" @click="openReceipt(row)">{{ receiptLabel(row) }}</AspButton>
              <AspButton variant="secondary" size="sm" data-test="book-row-edit" @click="openEdit(row)">{{ doorWord(row) }}</AspButton>
            </span>
          </template>
        </AspDataTable>
      </details>
      </template>

      <BookChart :payments="chartIn" :expenses="chartOut" />
    </template>

    <!-- Export is the last part of every tab that exports, below the list and
         the chart, built like Invoices' and Clients' groups (§3.159 Decision
         2, system_3 #11500; operator c70816 on #10985: "the export
         functionality should consistently be found in the same place").
         Outside the branches above, so it renders with no book loaded and
         with nothing counted yet. The caption names the selection because the
         file's totals depend on it (§3.143 Decision 7). -->
    <!-- Not offered while the page may be out of date (system_3 #12316,
         review point 1): the PDF is made from the lists on the page, and
         the CSV would disagree with what the page shows. They come back
         with the next refresh that arrives. -->
    <!-- While the page may be out of date the group stays where ze found it,
         its two files disabled with the reason under the heading and the
         same "Try again" as the line above the tabs (system_3 #12316
         amendment 1, design c86169 items 2 and 3; §3.127 Decision 7). -->
    <section class="export-group" aria-labelledby="book-export-heading" data-test="book-export">
      <h3 id="book-export-heading">Export</h3>
      <p v-if="stale" id="book-export-stale" class="export__stale muted" data-test="book-export-stale">
        The exports are not offered while this page may be out of date.
        {{ ' ' }}<AspButton variant="secondary" size="sm" data-test="book-export-retry" @click="$emit('retry')">Try again</AspButton>
      </p>
      <div class="export">
        <!-- One month or the whole book (system_3 #11635, #11497 item 12;
             operator c70883 on #10985; design ack on #11635). It scopes the
             file and filters nothing on the page, so it sits with the file.
             "Paid in": the Book's one calendar is the day the money moved
             (§3.140 Decision 1). It scopes both files below it. -->
        <div class="export__month" :style="{ '--export-month-ch': `${exportMonthChars}ch` }">
          <AspSelect v-model="exportMonth" :options="exportMonthOptions" label="Paid in" data-test="book-report-month" />
        </div>
        <AspButton
          variant="secondary"
          class="export__button"
          :loading="reportDownloading"
          :disabled="stale"
          :aria-describedby="describedBy(book ? 'book-report-caption' : '')"
          ref="reportButton"
          data-test="book-report-csv"
          @click="downloadBookReport"
        >
          Bookkeeping report (CSV)
        </AspButton>
        <p v-if="book" id="book-report-caption" class="export__scope muted" data-test="book-report-caption">{{ reportCaption }}</p>
        <!-- The Book's entries as a PDF (system_3 #11512, #11497 item 13;
             operator c70883 on #10985; design ack on #11512). A second file
             with its own name, because it holds something else: the CSV is
             sums by category and month, this is the entries. It is made in
             the browser from what the tab holds, so it needs the Book to
             have loaded; until then the button is disabled and the caption
             is the reason (§3.114). -->
        <!-- The PDF's format and size, above the button they shape
             (system_3 #13293, design ack c83384 1): between the CSV's
             caption and this button. The CSV keeps its format. -->
        <ExportFormat v-model="pdfChoice" surface="book" test="book-pdf-format" class="export__format" />
        <AspButton
          variant="secondary"
          class="export__button export__button--next"
          :loading="pdfDownloading"
          :disabled="!book || stale"
          :aria-describedby="describedBy('book-pdf-caption')"
          ref="pdfButton"
          data-test="book-pdf"
          @click="downloadBookPdf"
        >
          {{ pdfButtonLabel }}
        </AspButton>
        <p id="book-pdf-caption" class="export__scope muted" data-test="book-pdf-caption">{{ pdfCaption }}</p>
      </div>
      <p v-if="reportError" class="error refusal" role="alert" data-test="book-report-error">{{ reportError }}</p>
      <p v-if="pdfError" class="error refusal" role="alert" data-test="book-pdf-error">{{ pdfError }}</p>
      <!-- What the file could not print, said where its error would be:
           status, not an error (system_3 #12323 ruling 3). -->
      <p v-else-if="pdfUnprintable" class="export__note muted" role="status" data-test="book-pdf-unprintable">{{ pdfUnprintable }}</p>
    </section>
    </template>

    <!-- Every exit asks first when a name is typed (system_3 #11669,
         §3.166; A1's guard, unsentGuard.js). -->
    <!-- Opens in Name, the field ze opened it to type in (system_3 #12303
         ruling 1). -->
    <AspModal
      :open="presetDialogOpen"
      size="sm"
      title="Save as preset"
      initial-focus="[data-test=book-preset-name]"
      @update:open="onPresetOpenChange"
    >
      <div :inert="unsentAsking || undefined">
        <!-- A refusal of the name is said at the field; any other above
             the buttons (system_3 #12298 rulings 1 and 2). No maxlength: the
             server's 60-character refusal is the limit, and a paste stays
             whole (system_3 #12304 ruling 2). -->
        <AspInput
          ref="presetNameInput"
          v-model="presetName"
          label="Name"
          :error="presetNameError"
          data-test="book-preset-name"
          @keydown.enter.prevent="savePreset"
        />
      </div>
      <template #footer>
        <UnsentAsk v-if="unsentAsking" @keep="keepEditing" @discard="discardUnsent" />
        <!-- The shared footer, as every dialog of the app (system_3 #12305
             ruling 1, §3.114): on a phone Save stacks first, full width. -->
        <ModalActions v-else :refusal="presetError" refusal-test="book-preset-error">
          <AspButton variant="secondary" type="button" :disabled="presetSaving" data-test="book-preset-cancel" @click="onPresetOpenChange(false)">Cancel</AspButton>
          <AspButton ref="presetSaveButton" variant="primary" type="button" :loading="presetSaving" :disabled="!presetName.trim()" data-test="book-preset-confirm" @click="savePreset">Save</AspButton>
        </ModalActions>
      </template>
    </AspModal>

    <ExpenseReceiptDialog
      v-model:open="receiptOpen"
      :expense-id="receiptExpenseId"
      :expense-label="receiptExpenseLabel"
      @changed="onExpenseChanged"
    />
    <!-- The rows' edit dialogs, the same as Transactions' (§3.143 Decisions 5
         and 7, system_3 #10729). Save or Remove refetches the Book, and the
         write's own answer is applied first, so the row shows it whether or
         not the refresh arrives (system_3 #12316 amendment 3). -->
    <ManualPaymentDialog
      v-model:open="paymentEditOpen"
      :payment="editPayment"
      :clients="clients"
      :followers="(editPayment && followersOf.get(editPayment.id)) || []"
      @edited="(was, saved) => $emit('saved', { payments: [saved] })"
      @removed="$emit('saved', { removedPayments: [$event.id] })"
      @changed="changed"
    />
    <ManualExpenseDialog
      v-model:open="expenseEditOpen"
      :expense="editExpense"
      :categories="expenseCategories"
      :book="book"
      @edited="(was, saved) => $emit('saved', { expenses: [saved] })"
      @removed="$emit('saved', { removedExpenses: [$event.id] })"
      @changed="changed"
      @category-updated="onCategoryUpdated"
      @categories-changed="reloadExpenseCategories"
    />
  </section>
</template>

<script>
  import { AspButton, AspCheckbox, AspDataTable, AspEmptyState, AspInput, AspModal, AspSelect } from '@aspirant/design-system';
  import BookChart from './BookChart.vue';
  import ExpenseReceiptDialog from './ExpenseReceiptDialog.vue';
  import ManualExpenseDialog from './ManualExpenseDialog.vue';
  import ManualPaymentDialog from './ManualPaymentDialog.vue';
  import ModalActions from './ModalActions.vue';
  import UnsentAsk from './UnsentAsk.vue';
  import { unsentGuard } from './unsentGuard.js';
  import {
    CATEGORY_LABELS,
    bookReportCsvUrl,
    createBookPreset,
    deleteBookPreset,
    downloadBlob,
    errorOf,
    exportImage,
    formatBerlinDay,
    formatDay,
    writtenDay,
    formatMoney,
    getBookSelection,
    listExpenseCategories,
    putBookSelection,
    saveBlob,
    updateBookPreset,
  } from './api.js';
  import { latestRead } from './latestRead.js';
  import ExportFormat from './ExportFormat.vue';
  import { fileNameFor, formatLabel, rememberedChoice, wireOf, withTail } from './exportFormat.js';
  import { focusAfterRefusal, focusIfDropped } from './refusalFocus.js';
  import { refusalOf } from './refusals.js';
  import { ArmedPress } from './armedPress.js';
  import { bookFollowingRows, bookInvoice, doorWord, expenseParts, followsDoorName, newestFirst, paymentParts, receiptButtonLabel, rowName, sourceLabel } from './ledgerRows.js';
  import { namesAreSame } from './payerMatch.js';
  import { clientLabels, labelOf } from './clientLabels.js';
  import { fillEmptyMonths, groupByMonth, landedRows, monthKey, monthLabel, openGroupKeys } from './listGroups.js';
  import { BOOK_PDF_BUTTON, NOT_COUNTED_ROW, bookPdfCaption, bookPdfFromState, unprintableBookLine } from './bookPdf.js';
  import { coverage, unprintable } from './fontCoverage.js';
  import { rowsByPayment } from './refundRows.js';
  import { feeCentsWithin, feeRowsByMonth, writtenMonth } from './bookFees.js';
  import { INCOME_ORDER, WORK_ONLY, countableExpenseNames, countingSentence, countsInBook, nothingTicked, selectionName } from './bookSelection.js';
  import { categoryDisplay, inCategoryOrder, stillListed, withCategory } from './expenseCategories.js';

  // The income-and-expenses book (system_3 #10414-C): payments and
  // hand-entered expenses merged into one dated list, grouped by month, with
  // a per-month In/Out/Result head line (design_agent ruling, report 886 §2,
  // c63777 on #10415 — no running total). "What it was for" is the note, the
  // same field the operator already reads that way on the Payments tab
  // (#9656 c63755), led by the counterparty where one is known (system_3
  // #10459): an imported row's note is the bank's booking text ("Pagamento
  // con carta"), which says nothing about who was paid. Income in the default
  // ink, expenses in red with a minus sign, so colour is never the only
  // signal (c63777).
  // In, Out and Result over a set of rows: one sum for a month head and for
  // the period line, so the two cannot add up differently.
  // pdfmake (1.87 MB) and its fonts load when the Book tab opens, not with
  // the app's first page (system_3 #11650): the router loads this panel's
  // code with every first page, signed in or not, so a module-level import
  // put the library on all of them. It loads at the tab, not on the press,
  // so nothing is requested between the press and the download (security's
  // condition on #11512). One load is kept for the session; a failed load is
  // forgotten, and the press then says the PDF could not be made.
  let pdfMakeLoad = null;
  function loadPdfMake() {
    if (!pdfMakeLoad) {
      pdfMakeLoad = Promise.all([import('pdfmake/build/pdfmake'), import('pdfmake/build/vfs_fonts')])
        .then(([lib, fonts]) => {
          const pdfMake = lib.default || lib;
          const vfs = fonts.default || fonts;
          pdfMake.addVirtualFileSystem(vfs);
          // What the file's faces can draw, read from the fonts it embeds:
          // the regular face and the bold one (Medium) the headings use
          // (system_3 #12323).
          const bytes = (name) => Uint8Array.from(atob(vfs[name]), (c) => c.charCodeAt(0));
          return { pdfMake, has: coverage(bytes('Roboto-Regular.ttf'), bytes('Roboto-Medium.ttf')) };
        })
        .catch((err) => {
          pdfMakeLoad = null;
          throw err;
        });
    }
    return pdfMakeLoad;
  }

  const ROWS_UNREAD = 'The Book could not be loaded: your refunds and reversals did not arrive.';
  // The counting line's second sentence, while a fee is counted (system_3
  // #12411 ruling 7).
  const FEES_SENTENCE = 'Fees taken from those payments count as money out.';
  const BOTH_UNREAD = 'The Book could not be loaded: your expenses, refunds and reversals did not arrive.';

  const uncategorisedText = (n) => (n === 1 ? '1 payment is still Uncategorised and not counted.' : `${n} payments are still Uncategorised and not counted.`);

  // The Book counts euros (system_3 #12258): a row in another currency is
  // listed with its own amount, and left out of every total.
  const BOOK_CURRENCY = 'EUR';
  const inEuros = (record) => (record.currency || BOOK_CURRENCY) === BOOK_CURRENCY;

  // "2 entries in other currencies (USD) are not counted.", or '' for none.
  // The tab's line; the PDF writes its own in German (bookPdf.js).
  function notCountedText(rows) {
    const other = rows.filter((r) => !r.counted);
    if (!other.length) return '';
    const codes = [...new Set(other.map((r) => r.currency))].sort().join(', ');
    return other.length === 1
      ? `1 entry in another currency (${codes}) is not counted.`
      : `${other.length} entries in other currencies (${codes}) are not counted.`;
  }

  function totalsOf(rows) {
    let inCents = 0;
    let outCents = 0;
    for (const row of rows) {
      if (!row.counted) continue;
      if (row.type === 'in') inCents += row.amount_cents;
      else outCents += row.amount_cents;
    }
    return { inCents, outCents, resultCents: inCents - outCents };
  }

  // The Invoice column (system_3 #11509; design ack on that task): as wide as
  // "2026-014" needs (56px of text and the cell's 24px of padding come to
  // exactly 5rem, so the nearest half rem with room to spare).
  const INVOICE_COLUMN_REM = 5.5;

  export default {
    name: 'BookPanel',
    components: { AspButton, AspCheckbox, AspDataTable, AspEmptyState, AspInput, AspModal, AspSelect, BookChart, ExpenseReceiptDialog, ManualExpenseDialog, ManualPaymentDialog, ModalActions, ExportFormat, UnsentAsk },
    mixins: [unsentGuard],
    props: {
      payments: { type: Array, required: true },
      expenses: { type: Array, required: true },
      // The client book, for a hand payment's "Paid by" in its edit dialog.
      clients: { type: Array, default: () => [] },
      // What counts and zir presets, `{ selection, presets }` (§3.143
      // Decision 8); null while unread or when the read failed, and then the
      // Book counts nothing rather than guess.
      book: { type: Object, default: null },
      bookError: { type: String, default: '' },
      // The expenses have not arrived once in this visit (#12316 ruling 1).
      expensesUnread: { type: Boolean, default: false },
      // The refund and reversal rows stored from PayPal files (system_3
      // #12350), and whether they have not arrived once in this visit.
      refundRows: { type: Array, default: () => [] },
      refundRowsUnread: { type: Boolean, default: false },
      // The last refresh failed: the exports are not offered (#12316).
      stale: { type: Boolean, default: false },
    },
    emits: ['changed', 'book-changed', 'review-uncategorised', 'retry', 'saved'],
    data() {
      return {
        narrow: false,
        rowError: '',
        paymentEditOpen: false,
        editPayment: null,
        expenseEditOpen: false,
        editExpense: null,
        expenseCategories: [],
        reportDownloading: false,
        reportError: '',
        pdfDownloading: false,
        pdfError: '',
        pdfUnprintable: '',
        // The PDF's format and size, remembered in this browser (#13293).
        pdfChoice: rememberedChoice('book'),
        NOT_COUNTED_ROW,
        ROWS_UNREAD,
        FEES_SENTENCE,
        BOTH_UNREAD,
        // The month the export is scoped to, "YYYY-MM", or '' for the whole
        // book. Not remembered between visits: an export scoped by a
        // forgotten choice would be a wrong file that looks right. It stays
        // after a download, so the same month can be exported again.
        exportMonth: '',
        receiptOpen: false,
        receiptExpenseId: null,
        receiptExpenseLabel: '',
        // Zir expense categories are read with the Book (system_3 #12283,
        // after review 2): the counting line's "7 of your 12" needs its 12.
        // A failed read is tried again when "Change what counts" opens.
        categoriesLoaded: false,
        categoriesLoading: false,
        categoriesError: '',
        saving: false,
        selectionError: '',
        confirmingDelete: false,
        presetDialogOpen: false,
        // Save as preset's own write. The panel's `saving` is shared with its
        // selection writes, so the dialog's busy test needs its own flag
        // (system_3 #11669).
        presetSaving: false,
        presetName: '',
        presetError: '',
        presetNameError: '',
        // The name of a preset Save made but could not count by (system_3
        // #12324): said under "Change what counts" until ze changes what
        // counts or opens the dialog again.
        presetHalfSaved: '',
        // Every column but the description has a width and the layout is
        // fixed, so the columns line up from one month's table to the next
        // (§3.145 Decision 6). "Out" is wider: it carries the Receipt button.
        columns: [
          { key: 'paid_on', label: 'Date paid', width: '7.5rem' },
          // The header Transactions uses for the same "{who} · {what}" cell
          // (§3.159 Decision 6, system_3 #11502). It read "What it was for"
          // while the cell led with who paid, which the operator took for the
          // wrong value in the column (c70806 on #10985).
          // The row's identity (design ack on system_3 #11509): it leads the
          // design system's card, and it is the column whose room decides
          // when the table gives way to cards (design system, §3.165).
          { key: 'description', label: 'Who and what for', sortable: false, role: 'identity' },
          { key: 'category', label: 'Category', sortable: false, width: '11rem' },
          // Which invoice the money is on (system_3 #11509, operator c70806 on
          // #10985). As wide as "2026-014" needs, and the same in every
          // month's table. It shows wherever the table does: where the box
          // is too narrow the table itself gives way to its card list.
          { key: 'invoice', label: 'Invoice', sortable: false, width: `${INVOICE_COLUMN_REM}rem` },
          { key: 'in', label: 'In', align: 'right', sortable: false, width: '7.5rem' },
          { key: 'out', label: 'Out', align: 'right', sortable: false, width: '7.5rem' },
          // The row's door and, for an expense, Receipt left of it (§3.159
          // Decision 3): the width Transactions gives the same column, 12rem
          // since "Add receipt" (system_3 #11791).
          { key: 'actions', label: '', sortable: false, align: 'right', width: '12rem' },
        ],
        // Months ze opened or closed this visit, by key; a month not in here
        // takes the default. Kept through a refetch, never stored (§3.145
        // Decision 3).
        openGroups: {},
        // Where each row was (key -> month) when the Book last reported a
        // change of its own; the reload that follows is compared against
        // it. Null until then.
        revealFrom: null,
        revealCount: 0,
      };
    },
    computed: {
      // The namesakes' labels (system_3 #12393-B1), from the book as loaded.
      clientLabelMap() {
        return clientLabels(this.clients);
      },
      // The guard follows `open` (unsentGuard.js); here that is Save as
      // preset's, the panel's one guarded dialog (system_3 #11669).
      open() {
        return this.presetDialogOpen;
      },
      unsentBusy() {
        return this.presetSaving;
      },
      selection() {
        return this.book ? this.book.selection : null;
      },
      presets() {
        return this.book ? this.book.presets : [];
      },
      name() {
        return selectionName(this.selection, this.presets);
      },
      // The tab's: it counts once more than three are ticked, and lists
      // until zir categories are read (system_3 #12283 ruling 4).
      tabSentence() {
        const listed = this.categoriesLoaded ? stillListed(this.expenseCategories, this.expenses).map((c) => c.name) : null;
        return countingSentence(this.selection, this.presets, CATEGORY_LABELS, listed, (c) => categoryDisplay(c, this.expenseCategories));
      },
      nothingTicked() {
        return nothingTicked(this.selection);
      },
      // §3.143 Decision 7: only what the selection counts. Removed rows never
      // reach these lists (the server leaves them out).
      countedPayments() {
        if (!this.selection) return [];
        return this.payments.filter((p) => countsInBook(this.selection, { direction: 'in', category: p.category, kind: p.kind }));
      },
      countedExpenses() {
        if (!this.selection) return [];
        return this.expenses.filter((e) => countsInBook(this.selection, { direction: 'out', category: e.category }));
      },
      // Each payment's rows, for its dialog's list and its fixed Method and
      // Reference (system_3 #12350, rulings 1 and 7), as on Transactions.
      followersOf() {
        return rowsByPayment(this.refundRows);
      },
      // What the chart draws: the Book's own counted rows (system_3 #12258),
      // refunds and reversals among them (#13055), so its bars add exactly
      // what the month heads add. It says nothing of its own; the counting
      // line above it does.
      chartIn() {
        return this.rows.filter((r) => r.counted && r.type === 'in').map((r) => ({ kind: 'incoming', paid_on: r.paid_on, gross_cents: r.amount_cents }));
      },
      chartOut() {
        const out = this.rows.filter((r) => r.counted && r.type === 'out').map((r) => ({ paid_on: r.paid_on, amount_cents: r.amount_cents }));
        // Each month's fee rows, as its head counts them (#12411 ruling 6):
        // the chart is handed the sums, and works out no fee of its own.
        for (const [month, fees] of this.feeRows) {
          for (const f of fees) out.push({ paid_on: `${month}-01`, amount_cents: f.amount_cents });
        }
        return out;
      },
      // The payments whose fees the Book counts: money in that counts, in
      // euros (system_3 #12411 ruling 2, #12258).
      feePayments() {
        return this.countedPayments.filter((p) => p.kind === 'incoming' && inEuros(p));
      },
      // Each month's fee rows, "YYYY-MM" to rows (bookFees.js).
      feeRows() {
        return feeRowsByMonth(this.feePayments);
      },
      // While a fee is counted, the counting line says so (ruling 7).
      feesCounted() {
        return this.feeRows.size > 0;
      },
      notCountedSentence() {
        return notCountedText(this.rows);
      },
      uncountedUncategorised() {
        if (!this.selection || this.selection.income.includes('uncategorised')) return 0;
        return this.payments.filter((p) => p.kind === 'incoming' && p.category === 'uncategorised').length;
      },
      uncategorisedSentence() {
        return uncategorisedText(this.uncountedUncategorised);
      },
      // The current entry first, disabled: the preset's name, "(changed)"
      // once a tick differs from it, or "Custom" when its preset was deleted.
      // Then only the presets ze can switch to (system_3 #12283 ruling 5).
      presetOptions() {
        const others = this.presets.filter((p) => p.id !== this.selection.preset).map((p) => ({ value: p.id, label: p.name }));
        return [{ value: this.selection.preset, label: this.name, disabled: true }, ...others];
      },
      // The preset a changed selection goes back to; none for Custom.
      resetTo() {
        if (!this.selection || !this.selection.changed) return null;
        return this.presets.find((p) => p.id === this.selection.preset) || null;
      },
      // A tick before zir categories are read would turn "every expense" into
      // none, so the ticks wait for them.
      ticksLocked() {
        return this.saving || !this.categoriesLoaded;
      },
      ownPreset() {
        const p = this.presets.find((x) => x.id === this.selection.preset);
        return p && !p.builtin ? p : null;
      },
      incomeChoices() {
        return INCOME_ORDER.map((value) => ({ value, label: CATEGORY_LABELS[value] || value }));
      },
      // Zir expense categories, without Private (never offered), and without
      // one ze removed unless an expense still has it (§3.161 Decision 5).
      // Any category the selection already names is listed too, so no tick
      // is hidden.
      expenseChoices() {
        const names = new Set(countableExpenseNames(stillListed(this.expenseCategories, this.expenses)));
        if (this.selection) for (const n of this.selection.expense) names.add(n);
        return inCategoryOrder(names);
      },
      rows() {
        const income = this.countedPayments
          .filter((p) => p.kind === 'incoming')
          .map((p) => ({
            key: `p${p.id}`,
            id: p.id,
            type: 'in',
            direction: 'in',
            paid_on: p.paid_on,
            created_at: p.created_at,
            ...paymentParts(p),
            source: sourceLabel(p),
            categoryLabel: CATEGORY_LABELS[p.category] || p.category,
            // The stored category, from which the PDF makes its own word
            // (system_3 #12415).
            category: p.category,
            // Its issued invoice, as the column and as a line (system_3
            // #11509). An expense row has neither. Not named `invoice`: the
            // table prints `row[column.key]` itself wherever the cell's slot
            // renders nothing, which put this object in every empty cell.
            issuedInvoice: bookInvoice(p),
            amount_cents: p.gross_cents,
            currency: p.currency || BOOK_CURRENCY,
            counted: inEuros(p),
            payment: p,
          }));
        const outgoing = this.countedExpenses.map((e) => ({
          key: `e${e.id}`,
          id: e.id,
          type: 'out',
          direction: 'out',
          paid_on: e.paid_on,
          created_at: e.created_at,
          // Who and what, named as on Transactions (ledgerRows.js).
          ...expenseParts(e),
          source: sourceLabel(e),
          categoryLabel: categoryDisplay(e.category, this.expenseCategories),
          category: e.category,
          amount_cents: e.amount_cents,
          currency: e.currency || BOOK_CURRENCY,
          counted: inEuros(e),
          expense: e,
        }));
        // The refunds and reversals of the payments counted here (system_3
        // #12350, ruling 8), each in its own month at what it counts.
        const incoming = this.countedPayments.filter((p) => p.kind === 'incoming');
        const following = bookFollowingRows(incoming, this.refundRows, inEuros);
        // Newest day first, and on one day the row entered last first: the
        // order Transactions uses (§3.145 Decision 1).
        return [...income, ...outgoing, ...following].sort(newestFirst);
      },
      // By the month the money moved (§3.140 Decision 1), newest month first
      // (§3.145 Decision 1), each with its totals.
      // A month with no entries, from the oldest month with any through this
      // month, is a group of its own saying so (UX walk AM6, system_3
      // #11023): a missing month reads as no data, an empty one is a zero.
      months() {
        const grouped = groupByMonth(this.rows, (r) => r.paid_on);
        return fillEmptyMonths(grouped, this.today.slice(0, 7)).map((g) => {
          // A month's fee rows stand last, after every dated row, and count
          // in its Out (system_3 #12411 rulings 5 and 6). A month with a fee
          // has its payment, so a fee never makes a month.
          const rows = g.empty ? g.rows : [...g.rows, ...(this.feeRows.get(g.key) || [])];
          return { ...g, rows, ...totalsOf(rows) };
        });
      },
      // "All months", then every month the Book shows, newest first, named as
      // its month heads are. A month the Book marks "No entries" says so. A
      // chosen month the Book has stopped showing (what counts changed) stays
      // in the list, as the Invoices tab keeps its chosen month.
      exportMonthOptions() {
        const shown = this.months.map((m) => ({ key: m.key, label: m.label, empty: !!m.empty }));
        if (this.exportMonth && !shown.some((m) => m.key === this.exportMonth)) {
          shown.push({ key: this.exportMonth, label: monthLabel(this.exportMonth), empty: true });
          shown.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
        }
        return [{ value: '', label: 'All months' }, ...shown.map((m) => ({ value: m.key, label: m.empty ? `${m.label} · no entries` : m.label }))];
      },
      // The longest option's length, so the select is as wide as its longest
      // option and does not change width with the choice (the house face is
      // monospaced, so `ch` is exact).
      exportMonthChars() {
        return Math.max(...this.exportMonthOptions.map((o) => o.label.length));
      },
      // What the file will hold, said before the click (§3.132 Decision 7).
      // No count: the file is a grid of sums, not a list of entries.
      reportCaption() {
        if (!this.exportMonth) return `The entries counted with ${this.name}, by month and category`;
        const month = this.months.find((m) => m.key === this.exportMonth);
        const label = monthLabel(this.exportMonth);
        if (month && !month.empty) return `The entries counted with ${this.name} that were paid in ${label}, by category`;
        return `Nothing counted with ${this.name} was paid in ${label}. Every amount in the file is zero.`;
      },
      // The months the PDF holds: every month the Book shows, or the chosen
      // one. A chosen month the Book does not show is an empty month.
      pdfMonths() {
        // The tab's months, fee rows and their totals included: the file
        // prints a month's fee rows last, as the tab does (system_3 #12411
        // ruling 6, B2 #14379).
        const months = this.months;
        if (!this.exportMonth) return months;
        const shown = months.find((m) => m.key === this.exportMonth);
        return [shown || { key: this.exportMonth, label: monthLabel(this.exportMonth), rows: [], empty: true, inCents: 0, outCents: 0, resultCents: 0 }];
      },
      // The entries the file holds: its dated rows. A fee row is a month's
      // sum and not an entry, so it is not counted (#12411 ruling 6).
      pdfEntries() {
        return this.pdfMonths.reduce((n, m) => n + m.rows.filter((r) => r.type !== 'fee').length, 0);
      },
      pdfCaption() {
        const caption = bookPdfCaption({
          loaded: !!this.book,
          entries: this.pdfEntries,
          selectionName: this.name,
          monthKey: this.exportMonth,
          monthLabel: this.exportMonth ? monthLabel(this.exportMonth) : '',
        });
        // A picture format adds its size and shape (#13293, c83384 1).
        return this.book ? withTail(caption, this.pdfChoice) : caption;
      },
      // "Book entries (PDF)", or the chosen format (§3.159 Decision 2).
      pdfButtonLabel() {
        const format = formatLabel(this.pdfChoice.format);
        return format === 'PDF' ? BOOK_PDF_BUTTON : `Book entries (${format})`;
      },
      // Open now: zir own choice, else the newest month WITH entries; a lone
      // month is open (§3.145 Decision 3, §3.17 R3). The Book has no filter.
      // An empty month does not fold (there is nothing in it), so it is left
      // out here; otherwise an empty current month would take the default
      // and fold the newest month that has something to show.
      openKeys() {
        const folding = this.months.filter((m) => !m.empty);
        const newest = folding.length ? folding[0].key : '';
        return openGroupKeys(folding, { chosen: this.openGroups, defaultOpen: (g) => g.key === newest });
      },
      // Today in zir calendar, "YYYY-MM-DD" (Berlin, as every day on the
      // page is read).
      today() {
        return formatBerlinDay(new Date().toISOString());
      },
      // The period line (UX walk AM6, system_3 #11023): this quarter and the
      // year, each so far, over the same counted rows as the months below.
      periods() {
        const year = this.today.slice(0, 4);
        const quarter = Math.floor((Number(this.today.slice(5, 7)) - 1) / 3);
        const sofar = this.rows.filter((r) => String(r.paid_on || '').slice(0, 10) <= this.today);
        const inYear = sofar.filter((r) => monthKey(r.paid_on).slice(0, 4) === year);
        const inQuarter = inYear.filter((r) => Math.floor((Number(monthKey(r.paid_on).slice(5, 7)) - 1) / 3) === quarter);
        // Each counted payment's fee is added by its own day, under the same
        // "up to today" test as its gross; a month's fee row is never added
        // whole (system_3 #12411 ruling 6, case S).
        const inQuarterDay = (day) => day <= this.today && day.slice(0, 4) === year && Math.floor((Number(day.slice(5, 7)) - 1) / 3) === quarter;
        const inYearDay = (day) => day <= this.today && day.slice(0, 4) === year;
        const withFees = (t, within) => {
          const fees = feeCentsWithin(this.feePayments, within);
          return { inCents: t.inCents, outCents: t.outCents + fees, resultCents: t.resultCents - fees };
        };
        return [
          { key: 'quarter', label: `This quarter, Q${quarter + 1} ${year}`, ...withFees(totalsOf(inQuarter), inQuarterDay) },
          { key: 'year', label: `Year to date, ${year}`, ...withFees(totalsOf(inYear), inYearDay) },
        ];
      },
    },
    created() {
      this.presetDeleteArm = new ArmedPress(() => (this.confirmingDelete = false));
      // The expense categories: only the newest read is used (system_3
      // #13701). See `readCategories`.
      this.categoriesRead = latestRead();
      this.categoriesPending = false;
      this.categoriesFirst = false;
      this.categoriesSay = false;
      this.categoriesLatest = null;
    },
    watch: {
      // A new Format, Size or "Paid in" clears what was said about the last
      // file (#13293; #12298 ruling 4).
      pdfChoice() {
        this.pdfError = '';
        this.pdfUnprintable = '';
      },
      exportMonth() {
        this.pdfError = '';
      },
      confirmingDelete(on) {
        if (!on) this.presetDeleteArm.disarm();
      },
      // Editing the name clears what was said about it (system_3 #12298).
      presetName() {
        this.presetNameError = '';
        this.presetError = '';
      },
      // After a save from the Book's own dialogs, the month the row is in
      // now opens and the row is brought into view (§3.145 Decision 2).
      // Compared against the snapshot `changed()` took, so a change of what
      // counts, or the page's own first loads, open nothing.
      rows(now) {
        if (!this.revealFrom) return;
        const landed = landedRows(this.revealFrom, groupByMonth(now, (r) => r.paid_on), (r) => r.key);
        if (!landed.length) return;
        const open = { ...this.openGroups };
        for (const l of landed) open[l.group] = true;
        this.openGroups = open;
        if (landed.length <= this.revealCount) return;
        this.revealCount = landed.length;
        this.$nextTick(() => {
          const el = this.$el.querySelector(`[data-row-key="${landed[0].key}"]`);
          if (el) el.scrollIntoView({ block: 'nearest' });
        });
      },
    },
    mounted() {
      // Ready before the first press; a failure is reported by the press.
      loadPdfMake().catch(() => {});
      this.loadCategories();
      this.narrowQuery = window.matchMedia('(max-width: 640px)');
      this.narrow = this.narrowQuery.matches;
      this.onNarrowChange = (e) => {
        this.narrow = e.matches;
      };
      this.narrowQuery.addEventListener('change', this.onNarrowChange);
    },
    beforeUnmount() {
      this.categoriesRead.cancel();
      this.presetDeleteArm.disarm();
      if (this.narrowQuery) this.narrowQuery.removeEventListener('change', this.onNarrowChange);
    },
    methods: {
      categoryDisplay,
      formatDay,
      writtenDay,
      writtenMonth,
      formatMoney,
      // Records only zir own toggles: a default already matches `openKeys`.
      // Zir toggle also ends the reveal, so a late reload cannot reopen what
      // ze closed.
      onMonthToggle(key, event) {
        const open = event.target.open;
        if (open === this.openKeys.has(key)) return;
        this.revealFrom = null;
        this.openGroups = { ...this.openGroups, [key]: open };
      },
      // Every change the Book reports goes through here: it notes where each
      // row is now, so the reload can open the month a row lands in.
      changed() {
        this.revealFrom = new Map(this.rows.map((r) => [r.key, monthKey(r.paid_on)]));
        this.revealCount = 0;
        this.$emit('changed');
      },
      // A change of what counts ends the note `changed()` took: the reload
      // after a row's save has used it by then, and the rows this change
      // brings in open no month and scroll nothing (system_3 #12324, review
      // point 1). It also ends a half-saved preset's line.
      endReveal() {
        this.revealFrom = null;
        this.revealCount = 0;
        this.presetHalfSaved = '';
      },
      formatSignedMoney(cents, currency) {
        const sign = cents < 0 ? '-' : '';
        return `${sign}${formatMoney(Math.abs(cents), currency)}`;
      },
      async downloadBookReport() {
        if (this.reportDownloading) return;
        this.reportDownloading = true;
        this.reportError = '';
        try {
          await downloadBlob(bookReportCsvUrl(this.exportMonth), 'Auswertung.csv');
        } catch (err) {
          // Said beside the button: the tab's shared error line is at its
          // top, a screen or more above the Export group (system_3 #11500).
          this.reportError = errorOf(err).message;
          // The line renders under the button. When the button already sits at
          // the foot of a phone screen, that is below it, and a failed export
          // looked like nothing happened (system_3 #11623).
          this.$nextTick(() => {
            const el = this.$el.querySelector('[data-test="book-report-error"]');
            if (el) el.scrollIntoView({ block: 'nearest' });
          });
        } finally {
          this.reportDownloading = false;
          // A download keeps focus on its button (system_3 #12303 ruling 6).
          focusIfDropped(this, 'reportButton');
        }
      },
      // The PDF's document and name, from the tab's raw state: the module
      // makes every German word the file prints (system_3 #12415, §3.178
      // Decision 6). The file says what it counts and what it leaves out, as
      // the tab does (§3.143 Decision 7); for one month the Uncategorised
      // count is that month's.
      bookPdfParts(has) {
        const month = this.exportMonth;
        const uncounted = month
          ? this.payments.filter((p) => p.kind === 'incoming' && p.category === 'uncategorised' && monthKey(p.paid_on) === month).length
          : this.uncountedUncategorised;
        return bookPdfFromState({
          selection: this.selection,
          presets: this.presets,
          categories: this.expenseCategories,
          months: this.pdfMonths,
          monthKey: month,
          madeOn: this.today,
          uncategorised: this.uncountedUncategorised && uncounted ? uncounted : 0,
          // The file has the tab's columns, Invoice among them (system_3 #11509).
          withInvoice: true,
          now: new Date(),
          has,
          unprintable,
        });
      },
      // The file's error line, brought into view; focus stays on the button
      // (#12298 rulings 1 and 3).
      showPdfError(text) {
        this.pdfError = text;
        this.$nextTick(() => {
          const el = this.$el.querySelector('[data-test="book-pdf-error"]');
          if (el) el.scrollIntoView({ block: 'nearest' });
        });
      },
      async downloadBookPdf() {
        if (this.pdfDownloading || !this.book) return;
        this.pdfDownloading = true;
        this.pdfError = '';
        this.pdfUnprintable = '';
        try {
          // The fonts first: the document says what they cannot print.
          const { pdfMake, has } = await loadPdfMake();
          // Zir categories decide which of the app's words take
          // "(vorgegeben)" (§3.178 Decision 3). The tab reads them when it
          // opens; when that read failed, the press reads them, and a press
          // that cannot draws nothing rather than a file without the check.
          if (!this.categoriesLoaded) {
            const read = await this.readCategories({ first: true });
            if (!read.ok) throw read.err || new Error('Your expense categories could not be loaded.');
          }
          const { doc, lost, fileName } = this.bookPdfParts(has);
          // What is about to be drawn, for anything that wants to read the
          // document and not the drawn pages (the Book spec does).
          this.$el.dispatchEvent(new CustomEvent('book-pdf', { bubbles: true, detail: { fileName, doc } }));
          if (wireOf(this.pdfChoice)) {
            // A picture format: the same PDF, made into pictures by the
            // server (#13293). Its refusal is said where the PDF's is.
            const pdf = await pdfMake.createPdf(doc).getBlob();
            try {
              saveBlob(await exportImage(pdf, this.pdfChoice), fileNameFor(fileName, this.pdfChoice));
            } catch (err) {
              this.showPdfError(refusalOf(errorOf(err), { form: 'export' }).text);
              return;
            }
          } else {
            await pdfMake.createPdf(doc).download(fileName);
          }
          this.pdfUnprintable = unprintableBookLine(lost || { entries: 0, title: false });
        } catch {
          this.showPdfError('The PDF could not be made. Try again.');
        } finally {
          this.pdfDownloading = false;
          focusIfDropped(this, 'pdfButton');
        }
      },
      onExpenseChanged() {
        this.changed();
      },
      // After a Save that added or restored a category: every select and the
      // ticks follow at once.
      // A Remove or Restore in the expense dialog: the category as the server
      // now has it, in place, so every select on the page follows at once
      // (§3.161 Decision 4).
      // A file's caption, led by the stale line while it stands.
      describedBy(caption) {
        return [this.stale ? 'book-export-stale' : '', caption].filter(Boolean).join(' ') || undefined;
      },
      // The write's answer is newer than a category read still on its way,
      // so a fresh read takes that one's place (design c87046 on #13701).
      onCategoryUpdated(category) {
        this.expenseCategories = withCategory(this.expenseCategories, category);
        if (this.categoriesPending) this.readCategories();
      },
      // A failure is silent: the next dialog open or "Change what counts"
      // loads the list again.
      reloadExpenseCategories() {
        return this.readCategories();
      },
      // Every read of the expense categories (system_3 #13701). Only the
      // newest one's answer or failure is used. `first`: the read that marks
      // the list loaded ("Change what counts", the PDF press); `say`: a
      // failure is said under "Change what counts". A read that takes the
      // place of one still on its way takes over both, so a dropped first
      // read never leaves the list unloaded or `categoriesLoading` up. A
      // dropped read resolves to the newest read's outcome, { ok, err }.
      readCategories({ first = false, say = false } = {}) {
        const pending = this.categoriesPending;
        const isFirst = first || (pending && this.categoriesFirst);
        const sayIt = say || (pending && this.categoriesSay);
        const current = this.categoriesRead.start();
        this.categoriesPending = true;
        this.categoriesFirst = isFirst;
        this.categoriesSay = sayIt;
        if (isFirst) this.categoriesLoading = true;
        let read = null;
        const newest = () => (this.categoriesLatest && this.categoriesLatest !== read ? this.categoriesLatest : { ok: false, stale: true });
        read = (async () => {
          try {
            const list = await listExpenseCategories();
            if (!current()) return newest();
            this.expenseCategories = list;
            if (isFirst) {
              this.categoriesLoaded = true;
              this.categoriesError = '';
            }
            return { ok: true };
          } catch (err) {
            if (!current()) return newest();
            if (sayIt) this.categoriesError = `Your expense categories could not be loaded: ${errorOf(err).message}`;
            return { ok: false, err };
          } finally {
            if (current()) {
              this.categoriesPending = false;
              this.categoriesLoading = false;
            }
          }
        })();
        this.categoriesLatest = read;
        return read;
      },
      onChangeToggle(event) {
        if (event.target.open && !this.categoriesLoaded) this.loadCategories();
      },
      async loadCategories() {
        if (this.categoriesLoading) return;
        await this.readCategories({ first: true, say: true });
      },
      // The expense categories that count, as a list: the server takes
      // `expense_all` only for Work only unchanged (aspirant-server
      // `workOnlyRule`), so a changed selection and every preset name theirs.
      expenseList(selection) {
        return selection.expense_all ? countableExpenseNames(this.expenseCategories) : [...selection.expense];
      },
      // A tick applies at once. Back on exactly Work only, it says so again,
      // so the select stops reading "(changed)".
      countingFor(income, expense) {
        const all = countableExpenseNames(this.expenseCategories);
        const isWorkOnly =
          this.selection.preset === WORK_ONLY &&
          income.length === 1 &&
          income[0] === 'paid_work' &&
          all.every((n) => expense.includes(n));
        return isWorkOnly ? { income, expense_all: true, expense: [] } : { income, expense_all: false, expense };
      },
      tickIncome(category, on) {
        const income = on ? [...this.selection.income, category] : this.selection.income.filter((c) => c !== category);
        this.writeSelection({ ...this.countingFor(income, this.expenseList(this.selection)), preset: this.selection.preset });
      },
      tickExpense(name, on) {
        const current = this.expenseList(this.selection);
        const expense = on ? [...current, name] : current.filter((n) => n !== name);
        this.writeSelection({ ...this.countingFor([...this.selection.income], expense), preset: this.selection.preset });
      },
      choosePreset(id) {
        const p = this.presets.find((x) => x.id === id);
        if (!p) return;
        this.writeSelection({ income: [...p.income], expense_all: p.expense_all, expense: [...p.expense], preset: p.id });
      },
      async write(call) {
        if (this.saving) return false;
        this.saving = true;
        this.selectionError = '';
        this.endReveal();
        try {
          const book = await call();
          this.$emit('book-changed', { selection: book.selection, presets: book.presets });
          return true;
        } catch (err) {
          this.selectionError = refusalOf(errorOf(err), { form: 'book' }).text;
          return false;
        } finally {
          this.saving = false;
        }
      },
      writeSelection(body) {
        this.confirmingDelete = false;
        return this.write(() => putBookSelection(body));
      },
      openSavePreset() {
        this.presetHalfSaved = '';
        this.presetName = '';
        this.presetError = '';
        this.presetNameError = '';
        this.presetDialogOpen = true;
        this.takeUnsentBaseline();
      },
      // Esc, the scrim, the corner ✕, Cancel and Back: each asks first when a
      // name is typed (§3.166).
      onPresetOpenChange(value) {
        if (value) return;
        this.requestClose();
      },
      closeNow() {
        this.presetDialogOpen = false;
      },
      unsentValue() {
        return { name: this.presetName.trim() };
      },
      // Save the ticks under zir name, then count by that preset. The two
      // are one outcome (system_3 #12324, review point 2): when the preset
      // is made but the Book cannot be set to it, the preset goes into the
      // list, the dialog closes, and a line under "Change what counts" says
      // so. Saving that name again is then a duplicate, rightly.
      async savePreset() {
        const name = this.presetName.trim();
        if (!name || this.saving) return;
        const counting = { income: [...this.selection.income], expense_all: false, expense: this.expenseList(this.selection) };
        const namesBefore = new Set(this.presets.map((p) => p.name));
        this.saving = true;
        this.presetSaving = true;
        this.presetError = '';
        this.presetNameError = '';
        this.endReveal();
        let created = null;
        try {
          created = await createBookPreset({ name, ...counting });
          const book = await putBookSelection({ ...counting, preset: created.preset.id });
          this.$emit('book-changed', { selection: book.selection, presets: book.presets });
          this.presetDialogOpen = false;
        } catch (err) {
          if (created) {
            this.halfSaved(name, created);
            return;
          }
          // At the name when it is about the name, in zir words (system_3
          // #12300).
          const answer = errorOf(err);
          const { field, text } = refusalOf(answer, { form: 'preset', name });
          if (field === 'name' || answer.code === 'duplicate_preset') {
            this.presetNameError = text;
            focusAfterRefusal(this, 'presetNameInput');
            return;
          }
          // The create may have been stored before its answer was lost: a
          // preset of this name that was not in the list before is this
          // Save's.
          const book = await getBookSelection().catch(() => null);
          if (book && book.presets.some((p) => p.name === name && !namesBefore.has(p.name))) {
            this.halfSaved(name, book);
            return;
          }
          this.presetError = text;
          focusAfterRefusal(this, 'presetSaveButton');
        } finally {
          this.saving = false;
          this.presetSaving = false;
        }
      },
      halfSaved(name, book) {
        this.$emit('book-changed', { selection: book.selection, presets: book.presets });
        this.presetDialogOpen = false;
        this.presetHalfSaved = name;
      },
      updatePreset() {
        const p = this.ownPreset;
        const counting = { income: [...this.selection.income], expense_all: false, expense: this.expenseList(this.selection) };
        this.confirmingDelete = false;
        return this.write(() => updateBookPreset(p.id, counting));
      },
      deletePreset(event) {
        if (!this.confirmingDelete) {
          this.confirmingDelete = true;
          this.presetDeleteArm.arm(event);
          return;
        }
        if (!this.presetDeleteArm.answers(event)) return;
        this.confirmingDelete = false;
        const p = this.ownPreset;
        return this.write(() => deleteBookPreset(p.id));
      },
      // "Receipt" or "Add receipt", from the list's has_receipt (system_3
      // #11791, design spec on #11630). The dialog's `changed` refetches the
      // list, so the label follows an attach or a remove.
      receiptLabel(row) {
        return receiptButtonLabel(row.expense);
      },
      openReceipt(row) {
        this.receiptExpenseId = row.id;
        this.receiptExpenseLabel = `${this.writtenDay(row.paid_on)} · ${this.formatMoney(row.amount_cents, row.currency)}${row.who ? ` · ${row.who}` : ''}`;
        this.receiptOpen = true;
      },
      // The card's client (system_3 #12287), by Transactions' rule: "no
      // client" when none is linked, null when the client is the payer. A
      // client with a namesake is written by its label, even when its name is
      // the payer's (#12393-B1, c88391).
      cardClient(payment) {
        const c = payment && payment.client_id ? this.clients.find((x) => x.id === payment.client_id) : null;
        if (!c) return 'no client';
        if (this.clientLabelMap.has(c.id)) return labelOf(c, this.clientLabelMap);
        return namesAreSame(c.name, payment.sender_name) ? null : c.name;
      },
      // The card's body button's name (system_3 #11661): what it opens, and
      // the row, named as Transactions names it (#11567, #12257; rowName).
      cardBodyName(row) {
        if (row.follows) return followsDoorName(row);
        return `${doorWord(row)} ${row.type === 'in' ? 'payment' : 'expense'} for ${rowName(row)}`;
      },
      // §3.143 Decision 7: the row opens the dialog it opens on Transactions.
      async openEdit(row) {
        // A fee row opens nothing (system_3 #12411 ruling 5).
        if (row.type === 'fee') return;
        // A refund or reversal opens its payment's dialog (ruling 8).
        if (row.follows || row.type === 'in') {
          this.editPayment = row.follows || row.payment;
          this.paymentEditOpen = true;
          return;
        }
        this.editExpense = row.expense;
        this.expenseEditOpen = true;
        // On a failure the select still shows the row's own category; the
        // server refuses an unknown one, so nothing wrong can be stored.
        await this.readCategories();
      },
      // A row's door says what it does, as on Transactions (ledgerRows.js;
      // system_3 #14322, UX walk 2026-12-14 AM.2): "Open" on an issued
      // payment, "Edit" on every other row.
      doorWord,
      // A phone card's body opens its row's dialog; its Receipt button keeps
      // its own job.
      onCardTap(row, event) {
        if (row.type === 'fee') return;
        if (event.target.closest('button, input, select, label, a, [role="combobox"], [role="listbox"], [role="option"]')) return;
        this.openEdit(row);
      },
    },
  };
</script>

<style scoped>
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .error {
    margin: 0 0 var(--space-sm);
  }

  .unread {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
  }

  /* While the page may be out of date: the reason and its Try again under
     the Export heading, as clear of the month select as the heading is. */
  .export__stale {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
    margin: 0 0 var(--space-sm);
  }

  /* The footer wraps: the line takes its own row above the buttons. */
  /* The Export group, with the same rules as InvoicesPanel's: a heading,
     then the button and its caption as one column. */
  .export-group {
    margin-top: var(--space-lg);
  }

  .export-group h3 {
    margin: 0 0 var(--space-sm);
  }

  .export {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-2xs);
    max-width: 22rem;
  }

  .export__scope {
    margin: 0;
    font-size: var(--text-sm);
  }

  /* A second file's button sits clear of the first file's caption. */
  .export__button--next {
    margin-top: var(--space-sm);
  }

  /* With the PDF's Format and Size between them (system_3 #13293), the
     room goes above the selects, and the button sits under them as the
     CSV's button sits under "Paid in". */
  .export__format {
    margin-top: var(--space-sm);
  }

  .export__format + .export__button--next {
    margin-top: 0;
  }

  /* The month select sits above the button with a little more room than
     the button has to its caption. */
  .export__month {
    margin-bottom: var(--space-xs);
  }

  /* As wide as its longest option, whatever is chosen: the option's text
     plus the trigger's own padding and caret. */
  .export__month :deep(.select__trigger) {
    min-width: calc(var(--export-month-ch, 10ch) + 3.5rem);
  }

  .export-group > .error,
  .export-group > .export__note {
    margin-top: var(--space-sm);
  }

  .export__note {
    margin-bottom: 0;
  }

  .counting {
    margin-bottom: var(--space-md);
  }

  /* Muted and small, under the totals, wrapping at a reading width
     (system_3 #12283 ruling 1). */
  .counting__line {
    margin: 0 0 var(--space-xs);
    max-width: 70ch;
    font-size: var(--text-sm);
  }

  .change__body {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-sm) 0;
    max-width: 40rem;
  }

  /* "Reset to …" beside the select, on the trigger's line; it wraps under
     the select only where the row has no room (#12283 ruling 5). */
  .change__preset {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--space-2xs) var(--space-sm);
  }

  .change__preset :deep(.btn--link) {
    min-height: 44px;
  }

  .ticks {
    border: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .ticks > legend {
    font-weight: 600;
    margin-bottom: var(--space-2xs);
  }

  .ticks__note {
    flex-basis: 100%;
    margin: 0;
    font-size: var(--text-sm);
  }

  .change__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
  }

  /* §3.145: each month is a fold and the month line is its summary, on the
     shared `.fold-summary` (caret on the left, 44px row). The totals sit at
     the far end and wrap under the month name when the row is too narrow. */
  .month {
    margin-bottom: var(--space-sm);
  }

  .month[open] {
    margin-bottom: var(--space-lg);
  }

  .month__head {
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: var(--space-sm);
    row-gap: 0;
    padding-block: var(--space-2xs);
  }

  .month[open] > .month__head {
    margin-bottom: var(--space-sm);
  }

  /* The layout is fixed and the columns have widths, so they line up from
     one month's table to the next (§3.145 Decision 6). */
  /* The table's caption repeats the fold head right above it, so it is
     kept for a screen reader and not drawn (system_3 #12277 ruling 1). The
     design system draws any caption it is passed and has no hidden form, so
     the app hides it here (an app-layer override, as §3.114 makes for
     AspSegmented). */
  .month :deep(.data-table__caption) {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .month :deep(table) {
    table-layout: fixed;
    width: 100%;
  }

  /* One head on all four tabs (system_3 #12277 ruling 3): the month stays
     an h3, so the Book's outline is unchanged, and it takes the size and
     weight of the Transactions, Invoices and Clients heads, with no line
     under it. An empty month's head is the same h3 and follows. */
  .month__label {
    margin: 0;
    font-size: inherit;
    font-weight: 600;
  }

  /* A month with no entries (#11023): its head alone, no caret and nothing to
     open. Its name starts where a folding month's name starts, past the
     caret, so the column of month names stays straight. */
  .month__head--empty {
    display: flex;
    padding-inline-start: calc(1em + var(--space-xs));
  }

  /* The period line (#11023): this quarter and the year so far, above the
     months, in the month heads' own totals and inks. */
  /* First on the tab (#12283), so no top margin: plain text starts 8px
     under the tabs, as the counting line did (c73534 on #11020). */
  .period {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    margin: 0 0 var(--space-sm);
  }

  /* A row of the table's In, Out and Result columns, not prose: it spans the
     table, so the view's 1100px prose measure does not hold it (system_3
     #15200; #12283 rulings 2 and 6). */
  .period__line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: var(--space-sm);
    margin: 0;
    max-width: none;
  }

  .period__label {
    font-weight: var(--font-weight-bold);
  }

  .month__totals {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    margin: 0 0 0 auto;
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }

  /* The quarter's and the year's figures are as large as their labels, and
     Result is in the heading weight everywhere (system_3 #12283 rulings 2
     and 3). */
  .period__totals {
    font-size: inherit;
  }

  .month__totals .result {
    font-weight: 600;
  }

  /* Where the list is cards, each period is its label line and its figures
     line (ruling 3). The month heads keep their run (§3.145 Decision 4 as
     #12283 amends it). */
  .period__line {
    flex-direction: column;
    align-items: flex-start;
  }

  .period__totals {
    margin: 0;
  }

  /* Where the table renders (from 640px, and only while the open months show
     a table, not the design system's cards), In, Out and Result are three
     right-aligned columns: In and Out over the table's In and Out, Result
     over its last column, each inset by the cell's own padding. The same
     three positions on the quarter line, the year line and every month head
     (rulings 2 and 6, §3.145 Decision 4 as #12283 amends it). */
  @media (min-width: 641px) {
    .book-panel:not(:has(.month[open] .data-table--cards)) .period__line {
      flex-direction: row;
      align-items: baseline;
    }

    .book-panel:not(:has(.month[open] .data-table--cards)) .month__totals {
      display: grid;
      grid-template-columns: 7.5rem 7.5rem 12rem;
      gap: 0;
      margin-inline-start: auto;
    }

    .book-panel:not(:has(.month[open] .data-table--cards)) .month__totals > span {
      justify-self: end;
      padding-inline: var(--space-sm);
      white-space: nowrap;
    }
  }

  /* Income in the default ink (black is the operator's own choice, "in the
     black" — no override needed, it is simply the page's own text colour);
     expenses in the design system's error red, never the only signal since
     the amount also carries a minus sign (design_agent c63777/c63825). */
  .in-amount {
    color: var(--text-body);
  }

  .out-amount {
    color: var(--feedback-error-text);
  }

  .result.negative {
    color: var(--feedback-error-text);
  }

  .description {
    display: block;
    overflow-wrap: anywhere;
  }

  /* Under the row's who and what, on a line of its own (#12258). */
  .not-counted {
    display: block;
  }

  .muted {
    color: var(--text-muted);
  }

  /* An invoice number is "<prefix>-<n>" with a prefix of up to 20 characters,
     so no fixed width holds the longest: it wraps and is never cut (§3.72,
     system_3 #11509). */
  .invoice-number {
    overflow-wrap: anywhere;
  }

  .nowrap {
    white-space: nowrap;
  }

  .amount {
    font-variant-numeric: tabular-nums;
  }

  /* The row's last column: its actions on one line, the door last and flush
     with the row's right edge (§3.159 Decision 3). */
  .row-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-xs);
  }

  /* A button keeps its label whole: in a column too narrow for it, it would
     otherwise shrink and cut its own text. */
  .row-actions :deep(.btn) {
    flex: none;
  }

  .book-card__expense-actions {
    display: flex;
    gap: var(--space-xs);
    align-self: flex-start;
  }

  .book-cards {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  /* A card line with the door word at its end (system_3 #11022). */
  .card-line {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .card-door {
    flex: none;
    white-space: nowrap;
  }

  .book-card {
    border: 1px solid var(--border-subtle, currentColor);
    border-radius: var(--radius-lg);
    padding: var(--space-sm) var(--space-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  /* The card's body opens its row's edit dialog (system_3 #10729). */
  .book-card--tap {
    cursor: pointer;
  }

  /* The card's body button (system_3 #11661): no box of its own, the card's
     column inside it, so every line sits where it did. */
  .book-card .card-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    width: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: inherit;
  }

  .book-card .card-body:focus-visible {
    outline: none;
  }

  .book-card:has(> .card-body:focus-visible) {
    box-shadow: var(--shadow-focus);
    border-color: var(--text-body);
  }

  .book-card__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  /* The card's lines in Transactions' type (system_3 #12287): who and what
     in body ink, every other line muted at the small size. A payer's or a
     note's text may break anywhere. */
  .book-card__who,
  .book-card__what {
    display: block;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .book-card__what {
    white-space: pre-line;
  }

  .book-card .card-door {
    font-size: var(--text-sm);
  }

  .book-card .card-text {
    display: block;
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  @media (max-width: 640px) {
    /* On a phone the month select and the button each take the full width,
       the select first (§3.122 P5; design ack on system_3 #11635). */
    .export {
      max-width: none;
      align-items: stretch;
    }

    .export__month :deep(.select) {
      display: flex;
      width: 100%;
    }

    .export__month :deep(.select__trigger) {
      min-width: 0;
    }

    .export__button {
      width: 100%;
    }

    /* The totals take their own line under the month name, starting where
       the name starts (past the caret). */
    .month__totals {
      flex-basis: 100%;
      margin-left: calc(1em + var(--space-xs));
      padding-bottom: var(--space-2xs);
    }

    /* The period line has no caret to start past. */
    .period .month__totals {
      margin-left: 0;
    }

  }
</style>
