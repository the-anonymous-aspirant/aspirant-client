<template>
  <section class="payments-panel" data-test="payments-panel" data-armed-scope :style="barShown && barHeight ? { paddingBottom: `${barHeight}px` } : null">
    <div class="panel-head">
      <h2 class="visually-hidden">Transactions</h2>
      <!-- The four ways in, equal (§3.143 Decision 2, system_3 #10555): a
           payment by hand, an expense by hand (moved here from the Book, so
           a movement has one place to be recorded), then the PayPal and N26
           imports (#9760, #10534). All stay secondary; Create invoice holds
           the one primary slot.
           Below 640px they fold behind one "Add or import" disclosure, so the
           first screen goes to the payments (system_3 #11019-A2, UX walk AM2;
           Design ack c69874 item 1, amending Decision 2 below 640). It opens
           by itself while the list is empty, where adding is the only next
           step. At 640px and up the wrapper is a plain div. The import-state
           region below stays outside the fold, so a result or failure is
           never folded away. -->
      <!-- Not drawn in the removed view: nothing is entered there (system_3
           #12289 ruling 3). -->
      <component
        :is="narrow ? 'details' : 'div'"
        v-if="!removedOpen"
        class="ways-in-fold"
        :open="narrow ? foldOpen : undefined"
        data-test="ways-in-fold"
        @toggle="onFoldToggle"
        @click.capture="onFoldClick"
      >
      <summary v-if="narrow" ref="waysInSummary" class="fold-summary ways-in-fold__summary" data-test="ways-in-summary">Add or import</summary>
      <div class="ways-in">
        <AspButton variant="secondary" class="block-on-phone" data-test="manual-new" @click="manualOpen = true">
          Enter payment by hand
        </AspButton>
        <AspButton variant="secondary" class="block-on-phone" data-test="expense-new" @click="openExpense">
          Enter expense by hand
        </AspButton>
      <div class="upload">
        <input
          ref="fileInput"
          class="upload__input"
          type="file"
          accept=".csv,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          aria-label="PayPal activity CSV or Excel file"
          tabindex="-1"
          aria-hidden="true"
          data-test="payments-file"
          :disabled="importing || n26Parsing"
          @change="onFileChosen"
        />
        <AspButton
          variant="secondary"
          :loading="importing"
          :disabled="n26Parsing"
          class="block-on-phone"
          ref="paypalButton"
          data-test="payments-import"
          @click="$refs.fileInput.click()"
        >
          Import PayPal file
        </AspButton>
      </div>
      <div class="upload">
        <input
          ref="n26Input"
          class="upload__input"
          type="file"
          multiple
          accept=".csv,.pdf,text/csv,application/pdf"
          aria-label="N26 CSV export or PDFs"
          tabindex="-1"
          aria-hidden="true"
          data-test="n26-file-input"
          :disabled="n26Parsing || importing"
          @change="onN26Chosen"
        />
        <AspButton
          variant="secondary"
          :loading="n26Parsing"
          :disabled="importing"
          class="block-on-phone"
          ref="n26Button"
          data-test="n26-import"
          @click="$refs.n26Input.click()"
        >
          Import N26 files
        </AspButton>
      </div>
      </div>
      </component>
    </div>

    <div v-if="needsDateOrder" class="date-order" role="group" aria-labelledby="date-order-label" data-test="date-order">
      <p id="date-order-label">
        Every date in this PayPal {{ paypalNoun }} reads both ways (for example 07/08/2026). Which order does the file use?
      </p>
      <div class="date-order__actions">
        <!-- From the first press both are disabled and the pressed one shows
             it working: a second press sent the file again (system_3 #12322
             ruling 1). -->
        <AspButton variant="secondary" :loading="importing && dateOrderPressed === 'dmy'" :disabled="importing" data-test="date-order-dmy" @click="reimport('dmy')">
          Day/month (07/08 = 7 August)
        </AspButton>
        <AspButton variant="secondary" :loading="importing && dateOrderPressed === 'mdy'" :disabled="importing" data-test="date-order-mdy" @click="reimport('mdy')">
          Month/day (07/08 = 8 July)
        </AspButton>
      </div>
    </div>

    <!-- A list that has not arrived is not an empty list (system_3 #12316
         ruling 1): the payments are listed, and this says what is missing. -->
    <p v-if="expensesUnread" class="error refusal unread" role="alert" data-test="transactions-expenses-unread">
      <span>Your expenses could not be loaded, so only payments are listed.</span>
      {{ ' ' }}<AspButton variant="secondary" size="sm" data-test="transactions-expenses-retry" @click="$emit('retry')">Try again</AspButton>
    </p>
    <!-- The same for the refund and reversal rows (system_3 #12350): until
         they arrive no row is listed and no payment says what was taken
         back. -->
    <p v-if="refundRowsUnread" class="error refusal unread" role="alert" data-test="transactions-rows-unread">
      <span>Your refunds and reversals could not be loaded, so no payment shows what was taken back.</span>
      {{ ' ' }}<AspButton variant="secondary" size="sm" data-test="transactions-rows-retry" @click="$emit('retry')">Try again</AspButton>
    </p>

    <p v-if="importError" class="error refusal" role="alert" data-test="import-error">{{ importError }}</p>

    <AspCard v-if="summary" class="summary" padding="sm" data-test="import-summary">
      <p class="summary__line">
        <!-- The clause hangs on "imported" with no line break between, so the
             comma follows directly (system_3 #10040: a break here rendered
             "3 imported , 0 already imported"). -->
        PayPal {{ paypalNoun }}: read {{ summary.rows_read }} {{ summary.rows_read === 1 ? 'row' : 'rows' }}: <strong>{{ summary.imported }}</strong> imported<template v-if="summary.withdrawals"> (including {{ summary.withdrawals }} {{ summary.withdrawals === 1 ? 'bank withdrawal' : 'bank withdrawals' }})</template>,
        <template v-if="summary.refunds">{{ summary.refunds }} set to Refund, </template><template v-if="summary.refunds_or_reversals"><span data-test="paypal-summary-rows">{{ rowsAddedClause }}</span>, </template>{{ paypalPrior.already }} already imported, {{ summary.skipped }} skipped<template v-if="paypalPrior.removed"> ·&nbsp;<span data-test="paypal-summary-removed">{{ paypalPrior.removed }} removed earlier: <button type="button" class="summary__link" data-test="removed-link-in" @click="openRemoved('in')">restore it on Transactions</button></span></template><template v-if="paypalPrior.deleted"> ·&nbsp;<span data-test="paypal-summary-deleted">{{ deletedClause(paypalPrior.deleted) }}</span></template>.<template v-if="paypalDifferingLine">
          {{ ' ' }}<span data-test="paypal-summary-differing">{{ paypalDifferingLine }}</span></template><template v-if="expenseParts(paypalExpenses).length">
          {{ ' ' }}<span data-test="paypal-summary-expenses">Money out: <template v-for="(part, i) in expenseParts(paypalExpenses)" :key="part.key"><template v-if="i"> ·&nbsp;</template><span :data-test="`paypal-summary-expenses-${part.key}`"><template v-if="part.key === 'removed'">{{ part.count }} removed earlier: <button type="button" class="summary__link" data-test="removed-link-out" @click="openRemoved('out')">restore it on Transactions</button></template><template v-else>{{ part.text }}</template></span></template>.</span></template><template v-if="paypalCopyKept">
          {{ ' ' }}<span data-test="paypal-summary-copy-kept">{{ paypalCopyKept }}</span></template><template v-if="payerCandidates.length">
          {{ ' ' }}<span data-test="payers-clause">{{ payersClause }}</span></template>
      </p>
      <!-- A refund or reversal of a payment in the book, stored by this
           import or answered by a payment or row it stored (system_3 #12350,
           ruling 5): one lead-in, then one line each naming the payment, the
           day the money went back and what the Book counts of it, and its
           issued invoice, with the payment's door while the payment is live.
           Then a muted line each for the rows that found no payment and those
           already in the book as an expense. -->
      <div v-if="paypalRows.lines.length || paypalRows.unmatched || paypalRows.asExpense" class="summary__undone" data-test="paypal-undone">
        <template v-if="paypalRows.lines.length">
          <p class="summary__line" data-test="paypal-undone-lead">{{ rowsLead }}</p>
          <ul class="summary__undone-list">
            <li v-for="l in paypalRows.lines" :key="l.transaction_id" class="summary__undone-line" data-test="paypal-undone-line" :data-payment="l.payment.id">
              <span class="summary__undone-text" data-test="paypal-undone-text">{{ rowLineText(l) }}</span>
              <AspButton
                v-if="rowPayment(l)"
                variant="secondary"
                size="sm"
                data-test="paypal-undone-open"
                :aria-label="`Open the payment of ${formatMoney(l.payment.gross_cents, l.payment.currency)}${l.payment.sender_name ? ` from ${l.payment.sender_name}` : ''} on ${writtenDay(l.payment.paid_on)}`"
                @click="openEdit(rowPayment(l))"
                >Open</AspButton
              >
            </li>
          </ul>
        </template>
        <p v-if="paypalRows.unmatched" class="summary__line muted" data-test="paypal-rows-unmatched">{{ rowsUnmatchedLine }}</p>
        <p v-if="paypalRows.asExpense" class="summary__line muted" data-test="paypal-rows-as-expense">{{ rowsAsExpenseLine }}</p>
      </div>
      <!-- Its own line under the sentence, as a bordered button: at the end
           of the sentence in text style it was easy to miss (operator c70806
           on #10985; Design ack c71154 on system_3 #11507). No count on it:
           rows start unticked, so a number would promise additions the dialog
           does not make. The count is in the sentence above. -->
      <p v-if="payerCandidates.length" class="summary__actions">
        <AspButton variant="secondary" class="block-on-phone" data-test="payers-open" @click="payersOpen = true">Add payers…</AspButton>
      </p>
      <ul v-if="skippedReasons.length" class="summary__reasons">
        <li v-for="r in skippedReasons" :key="r.key">{{ r.count }} × {{ r.label }}</li>
      </ul>
    </AspCard>

    <!-- One import-state region serves both imports, so each line names its
         source, and one summary shows at a time (design_agent c60358). -->
    <AspCard v-if="n26Summary" class="summary" padding="sm" data-test="n26-summary">
      <p class="summary__line">
        N26: read {{ n26Summary.rows_read }} row{{ n26Summary.rows_read === 1 ? '' : 's' }} from
        {{ n26Summary.files }} file{{ n26Summary.files === 1 ? '' : 's' }}<template v-if="n26Headed">.</template><template v-else>:</template><template v-if="!n26Headed || n26Summary.payment_rows">
          {{ ' ' }}<span data-test="n26-summary-in"><template v-if="n26Headed">Money in: </template><strong>{{ n26Summary.imported }}</strong> imported, {{ n26Summary.duplicates }} already imported,
          {{ n26Summary.skipped }} skipped<template v-if="n26Summary.looked_alike">, <span data-test="n26-summary-looked-alike">{{ n26LookedAlikeClause }}</span></template><template v-if="!n26Headed"><template v-for="part in n26LeftOut" :key="part.key">, <span :data-test="`n26-summary-${part.key}`">{{ part.text }}</span></template></template><template v-if="n26Summary.removed_earlier"> ·&nbsp;<span data-test="n26-summary-removed">{{ n26Summary.removed_earlier }} removed earlier: <button type="button" class="summary__link" data-test="removed-link-in" @click="openRemoved('in')">restore it on Transactions</button></span></template><template v-if="n26Summary.deleted_earlier"> ·&nbsp;<span data-test="n26-summary-deleted">{{ deletedClause(n26Summary.deleted_earlier) }}</span></template>.</span></template><template v-if="n26Headed">
          {{ ' ' }}<span data-test="n26-summary-expenses">Money out: <template v-for="(part, i) in n26MoneyOut" :key="part.key"><template v-if="i && part.prior"> ·&nbsp;</template><template v-else-if="i">, </template><span :data-test="`n26-summary-expenses-${part.key}`"><template v-if="part.key === 'removed'">{{ part.count }} removed earlier: <button type="button" class="summary__link" data-test="removed-link-out" @click="openRemoved('out')">restore it on Transactions</button></template><template v-else>{{ part.text }}</template></span></template>.</span><template v-if="n26LeftOut.length">
          {{ ' ' }}<span data-test="n26-summary-left-out"><template v-for="(part, i) in n26LeftOut" :key="part.key"><template v-if="i">, </template><span :data-test="`n26-summary-${part.key}`">{{ part.text }}</span></template>.</span></template></template><template v-if="n26Summary.failures.length">
          {{ ' ' }}<span data-test="n26-summary-failures">{{ n26FailureLine }}</span></template><template v-if="(n26Summary.unreadable || []).length">
          {{ ' ' }}<span data-test="n26-summary-unreadable">{{ n26UnreadableLine }}</span></template><template v-if="payerCandidates.length">
          {{ ' ' }}<span data-test="payers-clause">{{ payersClause }}</span></template>
      </p>
      <!-- Its own line under the sentence, as a bordered button: at the end
           of the sentence in text style it was easy to miss (operator c70806
           on #10985; Design ack c71154 on system_3 #11507). No count on it:
           rows start unticked, so a number would promise additions the dialog
           does not make. The count is in the sentence above. -->
      <p v-if="payerCandidates.length" class="summary__actions">
        <AspButton variant="secondary" class="block-on-phone" data-test="payers-open" @click="payersOpen = true">Add payers…</AspButton>
      </p>
    </AspCard>

    <!-- §3.142 Decision 1: the import-state region's third line, one shows
         at a time with the other two. -->
    <AspCard v-if="manualSummary" class="summary" padding="sm" data-test="manual-summary">
      <!-- The expense is in this list now (§3.143 Decision 3, system_3
           #10630); the line keeps the imports' own words for it. -->
      <!-- With a receipt picked at entry (system_3 #11510) the line also says
           what became of it. The expense is kept either way. -->
      <p v-if="manualSummary.expense" class="summary__line" data-test="manual-summary-expense">
        <template v-if="manualSummary.receipt === 'attached'">By hand: 1 expense added to your book, with its receipt.</template>
        <template v-else-if="manualSummary.receipt === 'failed'">By hand: 1 expense added to your book. Its receipt was not attached. {{ manualSummary.reason }} Add it with “Add receipt” on that expense.</template>
        <template v-else>By hand: 1 expense added to your book.</template>
        <span v-if="manualSummary.counted" data-test="manual-summary-counted">{{ ' ' }}{{ manualSummary.counted }}</span>
      </p>
      <p v-else class="summary__line">
        By hand: saved {{ formatMoney(manualSummary.gross_cents, manualSummary.currency) }}<template v-if="manualSummary.sender_name"> from {{ manualSummary.sender_name }}</template>.<template v-if="manualSummary.followers">
          {{ ' ' }}<span data-test="manual-summary-followers">{{ manualSummary.followers === 1 ? '1 refund or reversal stored earlier now follows it.' : `${manualSummary.followers} refunds or reversals stored earlier now follow it.` }}</span></template><template v-if="manualSummary.client_name">
          {{ ' ' }}<span data-test="manual-summary-client-added">Added {{ addedClientText(manualSummary) }} to your client book.</span></template>
      </p>
    </AspCard>

    <!-- §3.142 Decision 5: the payers dialog's result, the region's fourth
         line; one shows at a time with the other three. -->
    <AspCard v-if="payersSummary" class="summary" padding="sm" data-test="payers-summary">
      <p class="summary__line">
        {{ payersSavedLine(payersSummary) }}
      </p>
    </AspCard>

    <!-- What a review started from these rows did (system_3 #11506), in the
         same region and the same words as on Invoices (#11505). It goes when
         ze ticks a row again or another result takes the region. -->
    <AspCard v-if="reviewSummary" class="summary" padding="sm" data-test="review-summary">
      <p class="summary__line" role="status">{{ reviewSummary }}</p>
    </AspCard>

    <!-- §3.145 Decision 2: an import says where its rows went, so a back-fill
         into an old month is not hunted for. -->
    <p v-if="landedIn && (summary || n26Summary)" class="summary__where muted" data-test="summary-landed">
      The new transactions are in {{ landedIn }}.
    </p>

    <!-- §3.143 Decision 6: the removed rows open in place of the list, with
         "Back to transactions" (system_3 #10633). -->
    <RemovedRows
      v-if="removedOpen"
      :payments="removedPayments"
      :expenses="removedExpenses"
      :direction="removedDirection"
      :categories="expenseCategories"
      :narrow="narrow"
      :followers="followers"
      @back="removedOpen = false"
      @changed="changed"
      @settled="dropRemoved"
      @empty="closeRemovedEmpty"
    />
    <template v-else>
    <!-- Nothing to filter or select before the first movement of money. -->
    <div v-if="listRows.length" class="toolbar">
      <!-- §3.143 Decision 3: the direction, then a category select whose
           options follow it. -->
      <div :ref="watchFilters" class="filters">
        <AspSegmented
          v-model="direction"
          :options="directionOptions"
          @update:model-value="clearListLines"
          aria-label="Show In, Out or All"
          class="direction"
          data-test="direction-filter"
        />
        <!-- Below 640px a set category that does not fit beside the strip
             takes a line of its own, and a name longer than that line wraps:
             a filter's state is never cut (system_3 #12293, §3.167 Decision
             3). At rest it stays beside the strip (c66182 on #10627, amended
             for the set state only). -->
        <div class="filter filter--category full-select" :class="{ 'filter--own-line': categoryOwnLine }">
          <AspSelect
            v-model="categoryFilter"
            :searchable="direction !== 'in'"
            @update:model-value="clearListLines"
            :options="filterOptions"
            aria-label="Show transactions of category"
            data-test="category-filter"
          />
        </div>
        <!-- "Which payments have I not invoiced yet?" (system_3 #11020, UX
             walk AM3): each invoice state is a filter with its count. Money
             out has no invoice, so the filter is not offered under Out. -->
        <div v-if="direction !== 'out'" class="filter filter--invoice full-select">
          <AspSelect
            v-model="invoiceFilter"
            :options="invoiceFilterOptions"
            @update:model-value="clearListLines"
            aria-label="Show payments by invoice status"
            data-test="invoice-filter"
          />
        </div>
      </div>
      <!-- One selection feeds every action, each enabled by its own
           condition (§3.143 Decision 4, §3.129): Set category for rows of
           one direction, Remove for any selected row, Create invoice and
           Generate invoices for Paid work only. Generate invoices is the
           panel's one primary, rightmost, and Create invoice is secondary
           beside it (§3.159 Decision 4, system_3 #11506; operator c70831 on
           #10985: "a button next to the current invoice button … our accent
           color, as this will be the one that is used the most"). -->
      <!-- Below 640px the group is not in the toolbar: it is a bar pinned to
           the bottom of the screen, there only while a row is ticked, so the
           list never moves under the finger that ticked (§3.157 Decision 2,
           system_3 #11371). It is teleported to <body> because the toolbar is
           a size container, and a contained ancestor would pin a fixed child
           to itself, not to the screen. From 640px it renders here, as before. -->
      <Teleport to="body" :disabled="!narrow">
      <component
        :is="narrow ? 'AspCard' : 'div'"
        v-if="!narrow || selected.length"
        ref="selectionBar"
        v-bind="narrow ? { padding: 'sm', class: 'selection-bar', 'data-test': 'selection-bar', role: 'region', 'aria-label': 'Actions for the selected transactions' } : { class: 'create' }"
      >
        <!-- §3.129 Decision 5's failure line leads the bar: the rows that
             failed stay ticked, so the bar and the line stay together. -->
        <template v-if="narrow">
          <p v-if="bulkError" class="error selection-bar__error refusal" role="alert" data-test="bulk-error">{{ bulkError }}</p>
          <p v-if="createError" class="error selection-bar__error refusal" role="alert" data-test="create-error">{{ createError }}</p>
          <p v-if="generateError" class="error selection-bar__error refusal" role="alert" data-test="generate-error">{{ generateError }}</p>
        </template>
        <div class="create__actions">
          <!-- In the phone's bar an armed Remove takes the first row alone
               until it is confirmed or disarmed: beside it Set category's
               count would be cut, and the count is what makes its one-tap
               write safe (ruling c71227 on system_3 #11019). -->
          <div v-if="!(narrow && confirmingRemove)" class="set-category full-select">
            <AspSelect
              :model-value="null"
              :searchable="selectedExpenses.length > 0"
              :options="setCategoryOptions"
              :placeholder="setCategoryPlaceholder"
              :aria-label="setCategoryName"
              :disabled="!canSetCategory || bulkSaving || removing"
              :aria-describedby="mixedSelection ? 'set-category-hint' : undefined"
              data-test="bulk-category"
              @update:model-value="setCategory"
            />
          </div>
          <!-- Arms first, like the row delete: "Remove (N)" becomes
               "Remove N transactions", and only a second press at least
               600 ms later removes (armedPress.js, system_3 #12313). -->
          <AspButton
            :variant="confirmingRemove ? 'destructive' : 'secondary'"
            :disabled="selected.length === 0 || bulkSaving || creating"
            :loading="removing"
            :aria-describedby="confirmingRemove && removeConsequence ? 'bulk-remove-hint' : undefined"
            class="block-on-phone bar-remove"
            data-test="bulk-remove"
            @click="removeSelected"
          >
            {{ removeLabel }}
          </AspButton>
          <!-- The phone's bar labels the pair "As 1 invoice" and "As 4
               invoices", because the desktop labels cannot fit half a row on
               any phone; their accessible names carry the verb. No lead line
               stands over them (design ruling c81392 on system_3 #12286).
               With one row ticked both would make the same single invoice,
               so only the primary shows (ruling c71227 on system_3 #11019),
               and one payment shows it alone at every width. Below 640px an
               invoice row no button can act from is not drawn (§3.173
               Decision 50, system_3 #12286). In the bar the row is its own
               flex line; from 640px it is no box, and the two buttons sit in
               the toolbar's row as before. -->
          <div v-if="!narrow || barInvoices" class="bar-invoices">
          <AspButton
            v-if="createShown"
            variant="secondary"
            :disabled="!canCreateOne || removing || generating"
            :loading="creating"
            :aria-describedby="createDescribedBy"
            :aria-label="barPair ? `Create one invoice from the ${selected.length} selected payments` : undefined"
            class="block-on-phone bar-pair"
            data-test="create-invoice"
            @click="createInvoice"
          >
            <template v-if="barPair">As 1 invoice</template>
            <template v-else>Create invoice{{ selected.length && !selectedExpenses.length ? ` from ${selected.length} payment${selected.length === 1 ? '' : 's'}` : '' }}</template>
          </AspButton>
          <!-- One draft per ticked payment, then the one-at-a-time review
               (system_3 #11505). Nothing is issued by this press. -->
          <AspButton
            :disabled="!generatable || removing || creating"
            :loading="generating && generatingRow === null"
            :aria-describedby="generateDescribedBy"
            :aria-label="barPair ? `Generate one invoice for each of the ${selected.length} selected payments` : undefined"
            class="block-on-phone bar-pair"
            data-test="generate-selected"
            @click="generateSelected"
          >
            {{ barPair ? `As ${selected.length} invoices` : generateLabel }}
          </AspButton>
          </div>
        </div>
        <!-- The hints share one reserved line under the buttons, so the
             at-rest hint, the empty line at one tick and the pair hint from
             two ticked leave the list where it was (design ruling c73141 on
             system_3 #11753). -->
        <div class="create__hints">
          <!-- Why Set category cannot act on this selection, in terms the
               owner can fix here (§3.114). -->
          <p v-if="mixedSelection && !barArmed" id="set-category-hint" class="create__hint" data-test="set-category-hint">
            Choose only In or only Out to set a category
          </p>
          <!-- What else an armed Remove does, said before it acts. -->
          <p v-if="confirmingRemove && removeConsequence" id="bulk-remove-hint" class="create__hint" role="status" data-test="bulk-remove-consequence">
            {{ removeConsequence }}
          </p>
          <!-- States why Create invoice and Generate invoices cannot act, in
               terms the owner can fix here; the server is still the rule (only
               paid work is invoiced). One line for the pair. -->
          <p v-if="createCaption && invoiceReasons" id="create-invoice-hint" class="create__hint" data-test="create-invoice-hint">
            {{ createCaption }}
          </p>
          <!-- Create invoice's own reason: one invoice holds one currency.
               Generate stays enabled, as it makes one draft per payment
               (system_3 #12258, design ack c76261). -->
          <p v-if="currencyCaption && invoiceReasons" id="create-currency-hint" class="create__hint" data-test="create-currency-hint">
            {{ currencyCaption }}
          </p>
          <!-- Generate's own reason, when the pair's line has nothing to say
               (§3.114; Design ack c71060). -->
          <p v-if="generateCaption && invoiceReasons" id="generate-hint" class="create__hint" data-test="generate-hint">
            {{ generateCaption }}
          </p>
          <!-- With two or more ticked the two buttons do different things with
               the same rows, so the line says which does what before a press. -->
          <p v-else-if="pairHint" id="generate-pair-hint" class="create__hint" data-test="generate-pair-hint">
            {{ pairHint }}
          </p>
        </div>
      </component>
      </Teleport>
    </div>
    <!-- On a phone these lead the bar while it shows (above); with nothing
         ticked there is no bar, so a failure is said here. -->
    <template v-if="!barShown">
      <p v-if="bulkError" class="error refusal" role="alert" data-test="bulk-error">{{ bulkError }}</p>
      <p v-if="createError" class="error refusal" role="alert" data-test="create-error">{{ createError }}</p>
      <p v-if="generateError" class="error refusal" role="alert" data-test="generate-error">{{ generateError }}</p>
    </template>

    <AspEmptyState
      v-if="listRows.length === 0"
      heading="Nothing recorded yet"
      message="Enter a payment or an expense by hand, or import a PayPal CSV or Excel file, or an N26 CSV export or PDFs."
      data-test="payments-empty"
    />
    <AspEmptyState
      v-else-if="shown.length === 0"
      variant="filtered"
      heading="Nothing matches this filter"
      data-test="payments-filtered-empty"
    />
    <!-- §3.145: the list folds by the month the money moved, newest first.
         The one "select all" sits above the months on both layouts and counts
         rows in open months only (Decision 5). -->
    <template v-else>
    <!-- The rule, said once where the rows are, while a payment whose
         category is text for it is in view (system_3 #12317 ruling 2, the
         form of §3.132 Decision 2). Below 640px no card offers a category,
         so nothing needs it (ruling 5). -->
    <p v-if="!narrow && onInvoiceShown" class="muted category-rule" data-test="category-rule">{{ categoryRule }}</p>
    <div v-if="visibleRows.length" class="select-all" data-test="select-all-shown">
      <AspCheckbox
        v-if="selectableShown.length"
        :model-value="allShownSelected"
        :indeterminate="someShownSelected"
        :label="selectAllLabel"
        @update:model-value="selectAllShown"
      />
      <!-- When no shown row can be selected, why (system_3 #11020, design
           ruling c73504 item 2; D2). Otherwise the label says it. -->
      <p v-if="unselectableShown && !selectableShown.length" class="muted select-all__note" data-test="select-all-note">{{ unselectableNote }}</p>
    </div>
    <details
      v-for="group in groups"
      :key="group.key"
      class="ledger-group"
      :open="openKeys.has(group.key)"
      data-test="ledger-group"
      :data-group="group.key"
      @toggle="onGroupToggle(group.key, $event)"
    >
    <summary class="fold-summary ledger-group__summary" data-test="ledger-group-summary">{{ group.label }} · {{ transactionCount(rowCount(group)) }}</summary>
    <!-- §3.114 card in §3.143 Decision 3's order: the checkbox, who top-left,
         the amount top-right, then the date and source muted, then what it
         was for, then the controls. -->
    <ul v-if="narrow" class="payment-cards" :aria-label="`Money in and out: ${group.label}`">
      <template v-for="row in group.rows" :key="row.key">
      <!-- An act's line in its row's place, a card of the list (system_3
           #12301 ruling 8). -->
      <li v-if="row.line" class="payment-card payment-card--line" data-test="payment-line" :data-line-for="row.rowKey">
        <RowLine
          :text="row.line.text"
          :amount="row.line.amount"
          :line-key="row.key"
          :restorable="row.line.restorable"
          :restore-name="`Restore ${row.who || row.what || row.transaction_id}`"
          :busy="restoringLine === row.key"
          @restore="restoreLine(row)"
        />
      </li>
      <li
        v-else
        class="payment-card"
        :class="{ 'payment-card--tap': !!(row.payment || row.expense || row.follows) }"
        :data-test="row.follows ? 'refund-row' : row.direction === 'in' ? 'payment-row' : 'expense-row'"
        :data-txn="row.transaction_id"
        :data-row-key="row.key"
        :data-direction="row.direction"
        @click="onCardTap(row, $event)"
      >
        <!-- The card's checkbox, first in reading order and outside its button
             (system_3 #11661; §3.132 Decision 6), laid over its own spot in
             the card's top line. A row it cannot act on has none. -->
        <span v-if="selectable(row)" class="card-check">
          <AspCheckbox
            :model-value="selected.includes(row.key)"
            :aria-label="`Select ${rowRef(row)}`"
            data-test="payment-select"
            @update:model-value="toggle(row.key, $event)"
          />
        </span>
        <!-- The card's body is its button: the card's text, named for what it
             opens, so a keyboard reaches it and a screen reader announces it
             (system_3 #11661, design ruling c72063 on #11022, §3.165
             Decision 3). Every other control sits after it. -->
        <component
          :is="row.payment || row.expense || row.follows ? 'button' : 'div'"
          :type="row.payment || row.expense || row.follows ? 'button' : undefined"
          class="card-body"
          :aria-label="row.payment || row.expense || row.follows ? cardBodyName(row) : undefined"
          data-test="card-body"
          @click="openCard(row)"
        >
        <div class="payment-card__top">
          <span class="payment-card__who">
            <!-- Room for the checkbox, which sits over this spot outside the
                 card's button: an input cannot be inside a button (#11661).
                 A row no checkbox can act on keeps only this room, so every
                 name starts on one edge (§3.129 Decision 6, c62100). -->
            <span class="card-check-space" aria-hidden="true" :data-test="selectable(row) ? undefined : 'payment-select-gutter'"></span>
            <span class="sender" data-test="row-who">{{ row.who || row.what || '—' }}</span>
          </span>
          <strong class="nowrap amount" :class="row.direction === 'in' ? 'in-amount' : 'out-amount'" data-test="row-amount">{{ signedAmount(row) }}</strong>
        </div>
        <!-- The card says at rest that it opens (system_3 #11022, UX walk AM5;
             design ack c72063): the tab's own door word, muted, at the end
             of a line the card already has, so no card grows. It is part of
             the card's one tap, not a second door (§3.159 Decision 3); a
             screen reader and a keyboard reach it as the body button's
             name (#11661). -->
        <span class="card-line">
          <span class="muted" data-test="row-date-line"><span class="nowrap">{{ writtenDay(row.paid_on) }}</span> · <span data-test="row-source">{{ row.source }}</span></span>
          <span v-if="row.payment || row.expense || row.follows" class="muted card-door" aria-hidden="true" data-test="card-door">{{ doorWord(row) }}</span>
        </span>
        <span v-if="row.who && row.what" class="note" data-test="row-what">{{ row.what }}</span>
        <template v-if="row.payment">
          <!-- The card is one anatomy on Transactions and the Book (system_3
               #12287, review points 2 and 5): who and amount, date · source
               and "Edit", what, then category · client · state. The payer's
               email and a hand entry's method and reference are in Edit
               payment, not on the card, and the client is named only when it
               is not the payer (§3.142 Decision 4's "the same"). -->
          <!-- Read as text on a phone; tapping the card opens Edit payment,
               which has both selects (§3.143 Decision 5). The two labelled
               selects made each card about 310px, so a 390x844 screen held
               fewer than three (system_3 #11019-A4, UX walk AM2; Design ack
               c69874 item 5, amending §3.143 Decision 3's Phone clause).
               Muted, except "Uncategorised", which is the value that decides
               "does it still need an invoice?" (S2). Each fact is a .dot-join
               unit: a phrase never breaks while it fits a line, and a line
               neither starts nor ends with a dot (system_3 #12287 ruling 10). -->
          <span class="category-line muted dot-join" data-test="row-category-client"><span class="dot-join__line"><span
            :class="{ 'category-line__open': row.payment.category === 'uncategorised' }"
            data-test="row-category"
          >{{ row.categoryLabel }}</span><span v-if="cardClient(row.payment) !== null"
          ><span class="dot-join__sep"> · </span><span data-test="row-client">{{ cardClient(row.payment) }}</span></span><span
            v-if="cardStateOnCategoryLine(row)"
          ><span class="dot-join__sep"> · </span><span
            :class="{ 'invoice-state--open': invoiceStateOf(row.payment) === 'none' }"
            data-test="row-invoice-state"
          >{{ invoiceStateText(row.payment) }}</span></span></span></span>
          <!-- What happened to the payment, after the category line
               (system_3 #12350 ruling 7). -->
          <span v-if="followLine(row.payment)" class="muted follow-line" data-test="payment-follow-line">{{ followLine(row.payment) }}</span>
          <span v-if="followOverLine(row.payment)" class="muted follow-line" data-test="payment-follow-over">{{ followOverLine(row.payment) }}</span>
          <!-- With no live invoice and no Generate button, the state ends the
               category line, which already carries the open mark, so the card
               gains no line (system_3 #11020, design ruling c73504 item 1).
               "Not invoiced" in body ink, "No invoice needed" muted. -->
          <span v-if="isPayPalTransferIntoN26(row.payment)" class="muted paid-work-reason" data-test="payment-no-paid-work-reason">Not paid work -- the PayPal payments it sums are, in the PayPal import</span>
        </template>
        <!-- An expense's category reads as text here; it is set from the
             selection and the edit dialog (system_3 #10631, #10632). -->
        <span v-else class="muted" data-test="row-category">{{ row.categoryLabel }}</span>
        <span v-if="!inBook(row)" class="muted not-in-book" data-test="row-not-in-book">Not in the Book</span>
        <span v-if="bookPartText(row)" class="muted not-in-book" data-test="row-book-part">{{ bookPartText(row) }}</span>
        </component>
        <template v-if="row.payment">
          <!-- The invoice's name opens it (system_3 #11568, design ack
               c71992): a link-variant button, so a tap opens the invoice and
               not the card (onCardTap skips buttons), and a tap beside it on
               this line opens nothing. -->
          <span v-if="row.invoice" class="muted invoice-line" data-test="row-invoice-line">
            <AspButton
              variant="link"
              class="invoice-link"
              :disabled="generating || creating || removing"
              :aria-label="invoiceLinkName(row)"
              data-test="row-invoice"
              @click="openRowInvoice(row)"
            >{{ row.invoice }}</AspButton>
          </span>
          <!-- The card's one button (Design ack c71060 answer 4). A press
               generates and does not open the card (`onCardTap`). Its state,
               "Not invoiced", shares the button's line, so the card gains no
               line and two cards stay whole on a 390×844 first screen
               (system_3 #11020, design ruling c73497 item 1; §3.157). -->
          <div v-if="canGenerateRow(row)" class="card-generate-row">
            <span class="muted invoice-state--open" data-test="row-invoice-state">Not invoiced</span>
            <AspButton
              variant="secondary"
              size="sm"
              class="card-generate"
              :disabled="generating || creating || removing"
              :loading="generating && generatingRow === row.payment.id"
              :aria-label="`Generate invoice for ${rowRef(row)}`"
              data-test="row-generate"
              @click="generateRow(row.payment)"
            >
              Generate invoice
            </AspButton>
          </div>
        </template>
        <!-- The one button inside an expense card, as on the Book's card
             (§3.159 Decision 3, system_3 #11501). A press opens the receipt
             and not the card (`onCardTap`). -->
        <AspButton v-if="row.expense" variant="ghost" size="sm" class="card-receipt" data-test="expense-receipt" @click="openReceipt(row)">{{ receiptLabel(row) }}</AspButton>
      </li>
      </template>
    </ul>
    <AspDataTable
      v-else
      :columns="columns"
      :rows="group.rows"
      row-key="key"
      density="compact"
      :caption="`Money in and out: ${group.label}`"
      :full-row="isLine"
      :row-attrs="(row) => (row.line ? { 'data-test': 'payment-line', 'data-line-for': row.rowKey } : { 'data-test': row.follows ? 'refund-row' : row.direction === 'in' ? 'payment-row' : 'expense-row', 'data-txn': row.transaction_id, 'data-direction': row.direction, 'data-row-key': row.key })"
    >
      <!-- An act's line, one row across every column (ruling 8). -->
      <template #full-row="{ row }">
        <RowLine
          :text="row.line.text"
          :amount="row.line.amount"
          :line-key="row.key"
          :restorable="row.line.restorable"
          :restore-name="`Restore ${row.who || row.what || row.transaction_id}`"
          :busy="restoringLine === row.key"
          @restore="restoreLine(row)"
        />
      </template>
      <template #cell-select="{ row }">
        <AspCheckbox
          v-if="selectable(row)"
          :model-value="selected.includes(row.key)"
          :aria-label="`Select ${rowRef(row)}`"
          data-test="payment-select"
          @update:model-value="toggle(row.key, $event)"
        />
        <AspCheckbox v-else :model-value="false" class="select-gutter" aria-hidden="true" tabindex="-1" data-test="payment-select-gutter" />
      </template>
      <!-- The source is a fact about the row, on its muted date line
           (§3.143 Decision 3). -->
      <template #cell-paid_on="{ row }">
        <span class="nowrap">{{ writtenDay(row.paid_on) }}</span>
        <span class="muted" data-test="row-source">{{ row.source }}</span>
      </template>
      <!-- The Book's line, "{who} · {what}", wrapping as the Book's does
           (system_3 #12275 ruling 1; §3.159 Decision 6: one header, one cell
           content). Under it one muted line, only for what that line does not
           say (ruling 2). The payer's e-mail is in Edit payment (#12287 review
           point 2). -->
      <template #cell-who="{ row }">
        <!-- Who and what are two facts of a dot-join (§3.167 Decision 2 as
             amended, #12287): a break falls between them and hides the dot,
             so no line ends with "·" (system_3 #14406). `row-what` holds the
             text without its dot. -->
        <span class="who-what dot-join" data-test="row-who-what"><span class="dot-join__line"><span class="who-what__who" data-test="row-who">{{ row.who || row.what || '—' }}</span><span
          v-if="row.who && row.what"
        ><span class="dot-join__sep"> · </span><span class="who-what__what" data-test="row-what">{{ row.what }}</span></span></span></span>
        <!-- Dot-joined, as the phone's lines are (§3.167 Decision 2 as
             amended, system_3 #12287 ruling 10): a break falls between two
             facts and hides the dot, so no line of it starts with "·"
             (system_3 #14324, UX walk AM.4). Method and reference are two
             facts inside one `payment-manual`, which lays out no box of its
             own; a one-fact part's test id is on its text, without the dot. -->
        <span v-if="row.payment && rowDetail(row.payment).length" class="muted row-detail dot-join" data-test="row-detail"><span class="dot-join__line"><template
          v-for="(part, i) in rowDetail(row.payment)"
          :key="part.test"
        ><span v-if="part.facts.length > 1" :data-test="part.test" class="row-detail__facts"><span
          v-for="(fact, j) in part.facts"
          :key="j"
        ><span v-if="i || j" class="dot-join__sep"> · </span>{{ fact }}</span></span><span v-else
        ><span v-if="i" class="dot-join__sep"> · </span><span :data-test="part.test">{{ part.facts[0] }}</span></span></template></span></span>
        <!-- The last lines of the cell: what happened to the payment
             (system_3 #12350 ruling 7). -->
        <template v-if="row.payment">
          <span v-if="followLine(row.payment)" class="muted row-detail follow-line" data-test="payment-follow-line">{{ followLine(row.payment) }}</span>
          <span v-if="followOverLine(row.payment)" class="muted row-detail follow-line" data-test="payment-follow-over">{{ followOverLine(row.payment) }}</span>
        </template>
      </template>
      <template #cell-category="{ row }">
        <!-- A payment on a draft or an issued invoice keeps its category, so
             its row offers no select: the category is text, and the
             Invoice column beside it says which invoice (system_3 #12317
             ruling 1; §3.173 Decision 13). -->
        <div v-if="row.payment && !onInvoice(row.payment)" class="cell-select">
          <AspSelect
            :model-value="row.payment.category"
            :options="categoryOptionsFor(row.payment)"
            :aria-label="categoryNameFor(row)"
            :disabled="saving.has(row.key)"
            data-test="payment-category"
            @update:model-value="patch(row.payment, { category: $event })"
          />
          <span v-if="isPayPalTransferIntoN26(row.payment)" class="muted paid-work-reason" data-test="payment-no-paid-work-reason">Not paid work -- the PayPal payments it sums are, in the PayPal import</span>
        </div>
        <!-- An expense's category is set on its row too, like a payment's
             (system_3 #11567, #11497 item 16; operator c71346 on #10985;
             design ack on #11567). Its options are zir expense categories in
             the Edit expense dialog's order, loaded the first time any
             expense's select opens: opening Transactions still asks for no
             categories. No "Add" here; a new category is made in the dialog
             (§3.161). -->
        <div v-else-if="row.expense" class="cell-select">
          <AspSelect
            :model-value="row.expense.category"
            :options="expenseOptionsFor(row.expense)"
            searchable
            :aria-label="categoryNameFor(row)"
            :disabled="saving.has(row.key)"
            data-test="table-expense-category"
            @open="ensureExpenseCategories"
            @update:model-value="patchExpenseCategory(row.expense, $event)"
          />
        </div>
        <!-- A refund or reversal follows its payment: no select (ruling 6). -->
        <span v-else-if="row.follows" class="muted" data-test="row-category">{{ row.categoryLabel }}</span>
        <span v-else data-test="row-category">{{ row.categoryLabel }}</span>
        <!-- A change the server still refused (the draft was made in another
             tab) is said here, under the cell it came from, in view where ze
             chose it; never at the foot of the list (system_3 #12317 ruling
             4). It goes when the row is written again or a filter changes. -->
        <p v-if="rowRefusal && rowRefusal.key === row.key" class="error refusal row-refusal" role="alert" data-test="row-category-refused">{{ rowRefusal.text }}</p>
        <!-- §3.143 Decision 3: the row the Book does not count says so. -->
        <span v-if="!inBook(row)" class="muted not-in-book" data-test="row-not-in-book">Not in the Book</span>
        <span v-if="bookPartText(row)" class="muted not-in-book" data-test="row-book-part">{{ bookPartText(row) }}</span>
      </template>
      <!-- One of three things (Design ack c71060): "Generate invoice" on a
           row that can be invoiced, the invoice's line on a row that has one,
           and nothing on any other row, because no action there would enable
           the button (§3.159 Decision 1: absent, not disabled). -->
      <template #cell-invoice="{ row }">
        <!-- Every payment states its invoice in words (system_3 #11020, D2),
             the Generate invoice row included. -->
        <span
          v-if="row.payment && !row.invoice && !isPayPalTransferIntoN26(row.payment)"
          class="muted invoice-state"
          :class="{ 'invoice-state--open': invoiceStateOf(row.payment) === 'none' }"
          data-test="row-invoice-state"
        >{{ invoiceStateText(row.payment) }}</span>
        <AspButton
          v-if="canGenerateRow(row)"
          variant="secondary"
          size="sm"
          :disabled="generating || creating || removing"
          :loading="generating && generatingRow === row.payment.id"
          :aria-label="`Generate invoice for ${rowRef(row)}`"
          data-test="row-generate"
          @click="generateRow(row.payment)"
        >
          Generate invoice
        </AspButton>
        <span v-else-if="row.invoice" class="muted">
          <AspButton
            variant="link"
            class="invoice-link"
            :disabled="generating || creating || removing"
            :aria-label="invoiceLinkName(row)"
            data-test="row-invoice"
            @click="openRowInvoice(row)"
          >{{ row.invoice }}</AspButton>
        </span>
      </template>
      <!-- §3.140 Decision 2: money in in body ink, money out in red with a
           minus sign, so colour is never the only signal. -->
      <template #cell-amount="{ row }">
        <span class="nowrap amount" :class="row.direction === 'in' ? 'in-amount' : 'out-amount'" data-test="row-amount">{{ signedAmount(row) }}</span>
      </template>
      <!-- The row's door, in the last column on every tab (§3.159 Decision 3,
           system_3 #11501; operator c70806 on #10985: "all the way to the
           right"). Edit replaced the row's Delete (§3.143 Decision 5, D12):
           removing lives in the dialog, and an issued invoice's payment opens
           read-only. An expense's other action, Receipt, sits left of it, so
           a receipt is reachable for an expense the Book does not count. -->
      <template #cell-actions="{ row }">
        <span class="row-actions">
          <template v-if="row.payment">
            <AspButton variant="secondary" size="sm" data-test="payment-edit" @click="openEdit(row.payment)">{{ doorWord(row) }}</AspButton>
          </template>
          <!-- A refund or reversal's door opens its payment (ruling 6). -->
          <template v-else-if="row.follows">
            <AspButton variant="secondary" size="sm" :aria-label="cardBodyName(row)" data-test="refund-edit" @click="openEdit(row.follows)">Edit</AspButton>
          </template>
          <template v-else-if="row.expense">
            <AspButton variant="secondary" size="sm" data-test="expense-receipt" @click="openReceipt(row)">{{ receiptLabel(row) }}</AspButton>
            <AspButton variant="secondary" size="sm" data-test="expense-edit" @click="openExpenseEdit(row.expense)">Edit</AspButton>
          </template>
        </span>
      </template>
    </AspDataTable>
    </details>
    </template>
    <!-- Absent at zero (§3.133 Decision 5). -->
    <AspButton v-if="removedCount && !removedReadFailed" variant="ghost" class="removed-show" data-test="removed-show" @click="openRemoved('all')">
      {{ showRemovedLabel(removedCount) }}
    </AspButton>
    </template>
    <p v-if="rowError" class="error refusal" role="alert" data-test="payment-error">{{ rowError }}</p>

    <ManualPaymentDialog
      v-model:open="manualOpen"
      :clients="clients"
      @changed="changed"
      @saved="onManualSaved"
      @open-payment="openLookAlike"
    />
    <!-- The same dialog edits a payment (§3.143 Decision 5, system_3 #10694). -->
    <ManualPaymentDialog
      v-model:open="editOpen"
      :payment="editPayment"
      :followers="(editPayment && followers.get(editPayment.id)) || []"
      :clients="clients"
      @changed="changed"
      @removed="onRowsRemoved([rowOf('p', $event.id)])"
      @edited="(was, saved) => onDialogEdited('p', was, saved)"
    />
    <ManualExpenseDialog
      v-model:open="expenseOpen"
      :categories="expenseCategories"
      :book="bookForDialogs"
      @changed="onExpenseSaved"
      @category-updated="onCategoryUpdated"
      @categories-changed="loadExpenseCategories()"
      @open-expense="openExpenseLookAlike"
    />
    <!-- The same dialog edits an expense (§3.143 Decision 5, system_3 #10695). -->
    <ManualExpenseDialog
      v-model:open="expenseEditOpen"
      :expense="editExpense"
      :categories="expenseCategories"
      :book="bookForDialogs"
      @changed="changed"
      @removed="onRowsRemoved([rowOf('e', $event.id)])"
      @edited="(was, saved) => onDialogEdited('e', was, saved)"
      @category-updated="onCategoryUpdated"
      @categories-changed="loadExpenseCategories()"
    />
    <!-- An expense's receipt, the dialog the Book opens (§3.159 Decision 3,
         system_3 #11501). -->
    <ExpenseReceiptDialog
      v-model:open="receiptOpen"
      :expense-id="receiptExpenseId"
      :expense-label="receiptExpenseLabel"
      @changed="changed"
    />
    <N26ImportDialog v-model:open="n26Open" :files="n26Files" :payments="payments" @imported="onN26Imported" />
    <PayPalExpensesDialog v-model:open="paypalExpensesOpen" :candidates="paypalExpenseCandidates" @done="onPayPalExpensesDone" />
    <PayersDialog
      v-model:open="payersOpen"
      :candidates="payerCandidates"
      :left-out="payerLeftOut"
      :clients="clients"
      @saved="onPayersSaved"
    />
  </section>
</template>

<script>
  import { AspButton, AspCard, AspCheckbox, AspDataTable, AspEmptyState, AspSegmented, AspSelect } from '@aspirant/design-system';
  import ExpenseReceiptDialog from './ExpenseReceiptDialog.vue';
  import ManualExpenseDialog from './ManualExpenseDialog.vue';
  import ManualPaymentDialog from './ManualPaymentDialog.vue';
  import N26ImportDialog from './N26ImportDialog.vue';
  import RemovedRows from './RemovedRows.vue';
  import PayPalExpensesDialog from './PayPalExpensesDialog.vue';
  import PayersDialog from './PayersDialog.vue';
  import {
    CATEGORY_LABELS,
    METHOD_LABELS,
    N26_MAX_FILES,
    SKIP_REASON_LABELS,
    copyKeptSentence,
    countPrior,
    errorOf,
    writtenDay,
    rowAction,
    formatMoney,
    importPayPalCSV,
    listExpenseCategories,
    listPayPalRows,
    listPayerCandidates,
    payersSavedLine,
    parseN26PDFs,
    patchExpense,
    patchPayment,
    listRemovedExpenses,
    listRemovedPayments,
    removeExpenses,
    removePayments,
    createDraft,
  } from './api.js';
  import { latestRead } from './latestRead.js';
  import { showRemovedLabel } from './removedLabel.js';
  import { doorWord, followsDoorName, invoiceState, receiptButtonLabel, rowName, transactionRows } from './ledgerRows.js';
  import { groupByMonth, landedRows, monthKey, monthSpanLabel, openGroupKeys } from './listGroups.js';
  import { REFUND_PAID, REVERSAL_RETURNED, nothingKept, nothingKeptCaption, overLine, paymentLine, rowsByPayment } from './refundRows.js';
  import RowLine from './RowLine.vue';
  import { ALREADY_RESTORED, DELETED_FOR_GOOD, SAVED_HIDDEN, isLine, lineRow, removedText, savedMovedText, withLines } from './rowLines.js';
  import { countsInBook } from './bookSelection.js';
  import { categoryOptions, inCategoryOrder, liveNames, withCategory } from './expenseCategories.js';
  import { PROXY_MAX_BYTES, refusalOf, withoutRowIds } from './refusals.js';
  import { namesAreSame } from './payerMatch.js';
  import { clientLabels, labelOf } from './clientLabels.js';
  import { focusIfDropped } from './refusalFocus.js';
  import { ArmedPress } from './armedPress.js';
  import { ON_INVOICE_CATEGORY_RULE, onInvoice } from './onInvoice.js';

  // "2 of 5 kept their category: 2026-08-12 €40.00, 2026-08-14 €25.00 (on an
  // issued invoice; cancel it first)." One shared reason closes the line;
  // mixed reasons follow each row.
  // `row` is a Transactions row (ledgerRows.js), of either direction.
  // "€", "US$": the symbol formatMoney prints for a code, or the code itself
  // where Intl does not know it.
  function currencySymbol(code) {
    try {
      const part = new Intl.NumberFormat('en-GB', { style: 'currency', currency: code }).formatToParts(0).find((p) => p.type === 'currency');
      return part ? part.value : code;
    } catch {
      return code;
    }
  }

  // How the bar's reason names one row (§3.173 Decision 50; design ack
  // c81378 on system_3 #12286): what its "Who and what for" cell leads with
  // and its amount as the row prints it, sign included: "Tomasz Zielinski,
  // €200.00", "Deutsche Bahn, -€89.00". A name over 32 characters keeps its
  // first 31 and "…", so the line keeps its count of lines; a row with
  // neither is named by its amount and day.
  const REASON_NAME_MAX = 32;
  function reasonName(row) {
    const amount = `${row.direction === 'out' ? '-' : ''}${formatMoney(row.amount_cents, row.currency)}`;
    const name = String(row.who || row.what || '').trim();
    if (!name) return `${amount} on ${writtenDay(row.paid_on)}`;
    const cut = name.length > REASON_NAME_MAX ? `${name.slice(0, REASON_NAME_MAX - 1).trimEnd()}\u2026` : name;
    return `${cut}, ${amount}`;
  }

  // Set category's count of the payments it did not send because they are on
  // an invoice (system_3 #12317 ruling 3).
  function skippedLine(k, total) {
    return `${k} of ${total} ${k === 1 ? 'was' : 'were'} not changed: ${k === 1 ? 'it is' : 'they are'} on an invoice.`;
  }

  // A row's category change the server refused because the payment is on a
  // draft, in the client's words (system_3 #12317 ruling 4).
  const NOT_CHANGED_ON_DRAFT = 'Not changed: this payment is on a draft invoice.';

  function bulkFailureLine(failed, total) {
    const k = failed.length;
    const head = `${k} of ${total} kept ${k === 1 ? 'its' : 'their'} category: `;
    const name = (f) => `${writtenDay(f.row.paid_on)} ${formatMoney(f.row.amount_cents, f.row.currency)}`;
    const shared = failed.every((f) => f.reason === failed[0].reason);
    if (shared) return `${head}${failed.map(name).join(', ')} (${failed[0].reason}).`;
    return `${head}${failed.map((f) => `${name(f)} (${f.reason})`).join(', ')}.`;
  }

  const PAYPAL_WRONG_FILE =
    "PayPal file: choose the CSV or Excel export from PayPal's activity download. A PDF statement cannot be read.";

  // PayPal import and categorisation (spec §4.3–4.4). Every payment starts
  // uncategorised; only "Paid work" can later be invoiced, and that rule is
  // the server's. Sender names, emails and notes are written by outside
  // payers, so they are only ever rendered as text interpolation.
  export default {
    name: 'PaymentsPanel',
    components: { AspButton, AspCard, AspCheckbox, AspDataTable, AspEmptyState, AspSegmented, AspSelect, ExpenseReceiptDialog, ManualExpenseDialog, ManualPaymentDialog, N26ImportDialog, PayPalExpensesDialog, PayersDialog, RemovedRows, RowLine },
    props: {
      payments: { type: Array, required: true },
      // Money out, in the same list (§3.143 Decision 3, system_3 #10630).
      expenses: { type: Array, default: () => [] },
      clients: { type: Array, required: true },
      // What the Book counts, for the "Not in the Book" flag; null unread.
      bookSelection: { type: Object, default: null },
      // The presets, for the name the expense dialog gives the selection
      // (system_3 #12284).
      bookPresets: { type: Array, default: () => [] },
      // `{ direction, category }` to open on, from the Book's "Review them".
      initialFilter: { type: Object, default: null },
      // Generating from rows (system_3 #11506): the view makes the call and
      // runs the review; the panel shows that it is under way, why it failed,
      // and afterwards what the review did.
      generating: { type: Boolean, default: false },
      // The page's invoice view is open (system_3 #11568): when it closes
      // after a row's invoice link opened it, focus comes back to the row.
      invoiceOpen: { type: Boolean, default: false },
      generateError: { type: String, default: '' },
      reviewSummary: { type: String, default: '' },
      // The expenses have not arrived once in this visit (#12316 ruling 1).
      expensesUnread: { type: Boolean, default: false },
      // The refund and reversal rows stored from PayPal files, each with the
      // id of the payment it follows (system_3 #12350), and whether they have
      // arrived: 'pending' | 'ok' | 'never' (#12316 ruling 1's pattern).
      refundRows: { type: Array, default: () => [] },
      refundRowsRead: { type: String, default: 'ok' },
    },
    // `saved` carries a write's own answer to the page, so a change that was
    // stored shows as stored whether or not the refresh after it arrives
    // (system_3 #12316 ruling 3, as review point 3 narrows it).
    emits: ['changed', 'saved', 'retry', 'open-invoice', 'generate', 'status-seen', 'clear-generate-error'],
    data() {
      return {
        importing: false,
        // The date order whose import is running: its button shows loading.
        dateOrderPressed: '',
        importError: '',
        summary: null,
        pendingFile: null,
        needsDateOrder: false,
        direction: 'all',
        directionOptions: [
          { value: 'all', label: 'All' },
          { value: 'in', label: 'In' },
          { value: 'out', label: 'Out' },
        ],
        categoryFilter: 'all',
        invoiceFilter: 'all',
        // Months ze opened or closed this visit, by key; a month not in here
        // takes the default. Kept through a refetch, never stored (§3.145
        // Decision 3).
        openGroups: {},
        // The same while a filter is active, when every month starts open
        // (§3.17 R2). Dropped whenever the filter changes or clears, so
        // clearing it brings back zir folds from before.
        filterOpen: {},
        // Where each row was (key -> month) when this panel last reported a
        // change of its own, a save, an import or a restore. The reload that
        // follows is compared against it; null until then, so the page's own
        // first loads (expenses arrive after payments) open nothing.
        revealFrom: null,
        revealCount: 0,
        // Set by an import, so its reload can name where the rows went; and
        // the months it named.
        importPending: false,
        landedIn: '',
        saving: new Set(),
        rowError: '',
        // A refused category change, under its row: { key, text } (system_3
        // #12317 ruling 4).
        rowRefusal: null,
        categoryRule: ON_INVOICE_CATEGORY_RULE,
        narrow: false,
        // Below 640px, a set category too long for the room beside the
        // direction strip (system_3 #12293).
        categoryOwnLine: false,
        // The phone's selection bar, measured, so the list can scroll its
        // last card fully above it (§3.157 Decision 2).
        barHeight: 0,
        // The phone's "Add or import" fold (#11019-A2): it follows "the list
        // is empty" until ze toggles it or uses a way in, and then stays as ze
        // left it (foldUserOpen), so a first row never shuts it under zir.
        foldTouched: false,
        foldUserOpen: false,
        // Row keys (`p<id>` / `e<id>`, ledgerRows.js), never bare ids:
        // payment and expense ids share one number space (security c66333
        // on system_3 #10630, carried to #10631 in c66336).
        selected: [],
        // The payment whose row button started the generation under way, or
        // null when the toolbar's did (or none is).
        generatingRow: null,
        // The row whose invoice link opened the invoice view (#11568).
        invoiceReturnKey: null,
        confirmingRemove: false,
        removing: false,
        expenseCategoriesRequested: false,
        bulkSaving: false,
        bulkError: '',
        creating: false,
        createError: '',
        manualOpen: false,
        editOpen: false,
        editPayment: null,
        expenseEditOpen: false,
        editExpense: null,
        // The expense whose receipt dialog is open (system_3 #11501).
        receiptOpen: false,
        receiptExpenseId: null,
        receiptExpenseLabel: '',
        expenseOpen: false,
        expenseCategories: [],
        manualSummary: null,
        n26Parsing: false,
        n26Open: false,
        // The removed view (§3.143 Decision 6, system_3 #10633).
        removedPayments: [],
        removedExpenses: [],
        removedOpen: false,
        // The lines acts left in their rows' places, as pseudo-rows
        // (system_3 #12301, rowLines.js). Gone when ze leaves the tab.
        lines: [],
        restoringLine: '',
        // A saved row, as it stood, until the refetch says where it went.
        editedFrom: null,
        removedDirection: 'all',
        // The last read of the removed rows failed: no ghost, and the view
        // keeps what it showed (system_3 #12289 amendment 1).
        removedReadFailed: false,
        n26Files: [],
        n26Summary: null,
        // §3.142 Decision 5: unlinked payers after an import, offered in the
        // payers dialog, and that dialog's result line.
        payerCandidates: [],
        payerLeftOut: {},
        payersOpen: false,
        payersSummary: null,
        // The last PayPal file's outgoing payments, offered as expenses
        // (system_3 #10438), and how many the owner added.
        paypalExpenseCandidates: [],
        // The last PayPal file's rows that undo a stored payment (#12259).
        paypalRows: { lines: [], unmatched: 0, asExpense: 0 },
        paypalExpensesOpen: false,
        paypalExpensesAdded: 0,
        // What the PayPal expense confirm counted as removed or deleted
        // earlier: { removed, deleted } (server PR 196).
        paypalExpensePrior: { removed: 0, deleted: 0 },
        columns: [
          // The row's checkbox (§3.132 Decision 6, system_3 #11748): in the
          // design system's card it leads the first line, before "Who and
          // what for", as the tab's own phone card puts it.
          { key: 'select', label: '', sortable: false, width: '2.5rem', role: 'select' },
          // Every column has a width and the layout is fixed, so the columns
          // line up from one month's table to the next (§3.145 Decision 6).
          // "Who and what for" takes what the others leave.
          // "Date paid", the Book's header for the same day (§3.159 Decision 6,
          // system_3 #11502): the day the money moved (§3.145).
          { key: 'paid_on', label: 'Date paid', width: '7.5rem' },
          // The row's identity, and Amount its figure (design ack on
          // system_3 #11627, §3.165): "Who and what for" leads the design
          // system's card, Amount sits top-right, and this column's room
          // decides when the table gives way to cards.
          { key: 'who', label: 'Who and what for', sortable: false, role: 'identity' },
          // The widest the table allows at 1280 with the sidebar open (system_3
          // #12275 ruling 3, design ruling c80662, option B). Measured in
          // Chromium: the table's box there is 1016px, the other columns take
          // 812px with "Who and what for" at its 24ch floor (168px), so 204px
          // is left: 12.75rem. Less the trigger's 34px and the cell's 24px,
          // that holds 146px of text, so the 18-character starter names
          // (144px) are on one line, and "materials and supplies" and
          // "studio rent and energy" (176px) wrap to two lines in the trigger,
          // never cut (review point 2). A wider column turns 1280 into cards.
          { key: 'category', label: 'Category', sortable: false, width: '12.75rem' },
          // Not narrowed for the Category (#12275 review point 3): its widest
          // state is the `sm` "Generate invoice", 138px plus 24px of padding.
          // The row's Client select stood here until system_3 #11506: the
          // operator asked for "a button replacing the client button … to
          // directly generate the invoice for that entry" (c70806 on #10985;
          // Design ack c71060). The client reads as text under who.
          { key: 'invoice', label: 'Invoice', sortable: false, width: '10.25rem' },
          // The last of the row's values, as the row reads (§3.143 Decision 3).
          { key: 'amount', label: 'Amount', align: 'right', sortable: false, width: '8rem', role: 'figure' },
          // The row's door and, for an expense, Receipt left of it (§3.159
          // Decision 3). Wide enough for both `sm` buttons on one line: 12rem
          // since "Add receipt" (system_3 #11791), 103px + 8px + Edit's 54px
          // + 24px of cell padding = 189px. At 10rem the pair ran 29px left,
          // over the amount.
          { key: 'actions', label: '', sortable: false, align: 'right', width: '12rem' },
        ],
      };
    },
    computed: {
      // The namesakes' labels (system_3 #12393-B1), from the book as loaded.
      clientLabelMap() {
        return clientLabels(this.clients);
      },
      // What the Book counts, for the expense dialogs, or null when it could
      // not be read (system_3 #12284).
      bookForDialogs() {
        return this.bookSelection ? { selection: this.bookSelection, presets: this.bookPresets } : null;
      },
      // Only rows the server marks removed: a list read without the removed
      // flag counts zero, whatever answered it.
      removedCount() {
        return this.removedPayments.length + this.removedExpenses.length;
      },
      // The PayPal line's counts of payments matching a record ze removed or
      // deleted for good (§3.143 Decision 6, design_agent c66225). Server
      // `duplicates` includes them, so "already imported" leaves them out.
      // Payments only: the file's outgoing rows are already counted as
      // skipped, so counting them here too would break the line's sum
      // (§3.130; #10634 dogfood, c66307). They are counted on the expense
      // sentence instead (paypalExpenses).
      // A row whose id is in the book with another amount, currency or date
      // (system_3 #12271 ruling 3): the server keeps the stored row and
      // names the row; it is still counted as already imported. At most
      // three ids, then how many more (the review's point 7).
      paypalDifferingLine() {
        const ids = (this.summary && this.summary.differing) || [];
        const n = ids.length;
        if (!n) return '';
        const shown = ids.slice(0, 3).join(', ');
        const list = n > 3 ? `${shown} and ${n - 3} more` : shown;
        return n === 1
          ? `1 row differs from what is in your book and was not changed: ${list}.`
          : `${n} rows differ from what is in your book and were not changed: ${list}.`;
      },
      paypalPrior() {
        const s = this.summary || {};
        return {
          already: Math.max(0, (s.duplicates || 0) - (s.removed_earlier || 0) - (s.deleted_earlier || 0)),
          removed: s.removed_earlier || 0,
          deleted: s.deleted_earlier || 0,
        };
      },
      // The expense sentence's counts: expenses added, and outgoing rows
      // matching an expense ze removed or deleted for good, from the
      // review's flags plus any its confirm met (c66307).
      // Ruling 5's count clause, beside "N set to Refund".
      rowsAddedClause() {
        const n = (this.summary && this.summary.refunds_or_reversals) || 0;
        return n === 1 ? '1 refund or reversal of a payment added' : `${n} refunds or reversals of payments added`;
      },
      // Ruling 5's lead-in, counted by payment: a partial refund and a later
      // reversal of the same payment are one payment, two lines. A payment
      // from this same file is in the book too, so it does not say "already
      // imported".
      rowsLead() {
        const lines = this.paypalRows.lines;
        const n = new Set(lines.map((l) => l.payment.id)).size;
        if (lines.every((l) => l.kind === REVERSAL_RETURNED)) {
          return n === 1 ? '1 payment in your book had a reversal returned:' : `${n} payments in your book had reversals returned:`;
        }
        return n === 1 ? '1 payment in your book was refunded or reversed:' : `${n} payments in your book were refunded or reversed:`;
      },
      // The two muted lines: they state the rule (§3.130 Decision 2).
      rowsUnmatchedLine() {
        return this.paypalRows.unmatched === 1
          ? '1 refund or reversal could not be matched to a payment in your book. It is stored, and counts only once that payment is in your book.'
          : `${this.paypalRows.unmatched} refunds or reversals could not be matched to payments in your book. They are stored, and count only once those payments are in your book.`;
      },
      rowsAsExpenseLine() {
        return this.paypalRows.asExpense === 1
          ? '1 refund or reversal is already in your book as an expense, so it does not follow its payment. To change that, delete the expense for good (remove it first if it is still on Transactions) and import this file again.'
          : `${this.paypalRows.asExpense} refunds or reversals are already in your book as expenses, so they do not follow their payments. To change that, delete the expenses for good (remove them first if they are still on Transactions) and import this file again.`;
      },
      paypalExpenses() {
        const exp = countPrior(this.paypalExpenseCandidates);
        return {
          added: this.paypalExpensesAdded,
          removed: exp.removed + this.paypalExpensePrior.removed,
          deleted: exp.deleted + this.paypalExpensePrior.deleted,
        };
      },
      // The N26 line's shapes (system_3 #12271): with no money out it reads
      // as before, one sentence; with money out, "Money in:" (when there is
      // any) and "Money out:" are two sentences, and the rows left out follow
      // both, since a Space move is counted in either direction. A failure
      // stays the last sentence.
      n26Headed() {
        return Boolean(this.n26Summary && this.n26Summary.expense_rows);
      },
      // The money-out sentence: today's parts plus the rows not added; a
      // zero is not printed (c66307). The prior rows keep their "·".
      n26MoneyOut() {
        const s = this.n26Summary || {};
        const parts = [];
        const added = s.expenses_added || 0;
        if (added) parts.push({ key: 'added', text: `${added} expense${added === 1 ? '' : 's'} added to your book` });
        // The dialog's own word for that row, "Already in your expenses"
        // (design c76712 on #12271, choice b).
        if (s.expenses_already) parts.push({ key: 'already', text: `${s.expenses_already} already in your expenses` });
        if (s.expenses_not_added) parts.push({ key: 'not-added', text: `${s.expenses_not_added} not added` });
        if (s.expenses_removed_earlier) parts.push({ key: 'removed', prior: true, count: s.expenses_removed_earlier });
        if (s.expenses_deleted_earlier) parts.push({ key: 'deleted', prior: true, text: this.deletedClause(s.expenses_deleted_earlier) });
        return parts;
      },
      // The rows the server left out of the N26 files, in the line's order.
      n26LeftOut() {
        const s = this.n26Summary || {};
        const parts = [];
        if (s.paypal_transfers) parts.push({ key: 'paypal', text: this.n26PayPalClause });
        if (s.space_transfers) parts.push({ key: 'space-transfer', text: this.n26SpaceTransferClause });
        if (s.zero_amounts) {
          const zero = formatMoney(0, 'EUR');
          parts.push({
            key: 'zero',
            text: s.zero_amounts === 1 ? `1 row of ${zero} left out` : `${s.zero_amounts} rows of ${zero} left out`,
          });
        }
        return parts;
      },
      // A look-alike row the review left unticked and ze did not send
      // (#12271 ruling 2): not zir own skip.
      n26LookedAlikeClause() {
        const n = (this.n26Summary && this.n26Summary.looked_alike) || 0;
        return n === 1
          ? '1 looked like a payment already in your book and was not imported'
          : `${n} looked like payments already in your book and were not imported`;
      },
      incoming() {
        return this.payments.filter((p) => p.kind === 'incoming');
      },
      // Both directions in one list, newest first (§3.143 Decision 3).
      rows() {
        return transactionRows(this.incoming, this.expenses, this.expenseCategories, this.refundRowsRead === 'ok' ? this.refundRows : []);
      },
      // Each payment's stored rows, by its id; none until the rows arrive, so
      // no payment says "nothing was taken back" before they are read.
      followers() {
        return this.refundRowsRead === 'ok' ? rowsByPayment(this.refundRows) : new Map();
      },
      refundRowsUnread() {
        return this.refundRowsRead === 'never';
      },
      // The rows with the lines merged in, in the list's order (#12301).
      listRows() {
        return withLines(this.rows, this.lines);
      },
      // Open while the list is empty, where adding is the only next step
      // (Design ack c69874 item 1, D1); closed otherwise, until touched.
      foldOpen() {
        return this.foldTouched ? this.foldUserOpen : this.rows.length === 0;
      },
      // The rows the direction and category filters let through, before the
      // invoice filter: what the invoice filter's counts are out of.
      shownByCategory() {
        return this.listRows.filter(
          (r) =>
            (this.direction === 'all' || r.direction === this.direction) &&
            (this.categoryFilter === 'all' || r.category === this.categoryFilter),
        );
      },
      shown() {
        if (this.invoiceFilter === 'all') return this.shownByCategory;
        return this.shownByCategory.filter((r) => r.payment && this.invoiceStateOf(r.payment) === this.invoiceFilter);
      },
      // "All invoice states", then each state with the number of loaded
      // payments it shows under the other filters, every month counted,
      // folded or not; a zero is said, not dropped (system_3 #11020, design
      // ack c73490 item 2, D2).
      invoiceFilterOptions() {
        const counts = { none: 0, draft: 0, issued: 0, not_needed: 0 };
        for (const r of this.shownByCategory) if (r.payment && !r.line) counts[this.invoiceStateOf(r.payment)] += 1;
        return [
          { value: 'all', label: 'All invoice statuses' },
          { value: 'none', label: `Not invoiced (${counts.none})` },
          { value: 'draft', label: `Draft (${counts.draft})` },
          { value: 'issued', label: `Invoiced (${counts.issued})` },
          { value: 'not_needed', label: `No invoice needed (${counts.not_needed})` },
        ];
      },
      // Select all says what it selects and out of how many: a row on an
      // issued invoice has no checkbox (system_3 #11020, D2).
      unselectableShown() {
        return this.visibleRows.length - this.selectableShown.length;
      },
      // The shown rows that follow a payment (system_3 #12350 ruling 6): never
      // ticked, and named apart from the invoiced ones.
      followingShown() {
        return this.visibleRows.filter((r) => r.follows).length;
      },
      // Why the shown rows that cannot be ticked cannot, one reason each.
      // A reason never wraps inside itself: its spaces do not break, so the
      // label wraps only after a "·" (ruling 6, amending §3.167 Decision 4).
      unselectableReasons() {
        const f = this.followingShown;
        const k = this.unselectableShown - f;
        const keep = (text) => text.replace(/ /g, '\u00a0');
        return [
          k ? keep(`${k} invoiced`) : '',
          f ? keep(f === 1 ? '1 follows its payment' : `${f} follow their payments`) : '',
        ].filter(Boolean);
      },
      selectAllLabel() {
        const n = this.selectableShown.length;
        if (!this.unselectableShown) return `Select all ${n} shown`;
        // One line at every width; the no-break space keeps "shown ·" together
        // where it wraps (design ruling c73504 item 2).
        if (!this.followingShown) return `Select all ${n} of ${this.visibleRows.length} shown\u00a0· ${this.unselectableShown} invoiced`;
        const lead = `Select all ${n} of ${this.visibleRows.length} shown`.replace(/ /g, '\u00a0');
        return [lead, ...this.unselectableReasons].join('\u00a0· ');
      },
      // With nothing selectable the checkbox stays absent and this line says
      // why (design ruling c73504 item 2; #12350 ruling 6 with a row).
      unselectableNote() {
        if (!this.followingShown) return `All ${this.unselectableShown} shown are invoiced, so none can be selected.`;
        return `None of the ${this.unselectableShown} shown can be selected: ${this.unselectableReasons.join('\u00a0· ')}.`;
      },
      categoryOptions() {
        return Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }));
      },
      // The category select's options follow the direction: income
      // categories, expense categories, or both (§3.143 Decision 3). Under
      // All they sit in two AspSelect groups, In then Out, with bare labels:
      // "Other" is both an income and an expense category, and the group
      // names its side (design_agent c66290 on system_3 #10630). "All
      // categories" stays a plain option above both groups, so ze always has
      // a way back to every row (c66693 on #10702). Under In or Out the list
      // is flat. Expense categories are the ones zir rows carry: the panel
      // makes no categories request until the expense dialog opens
      // (invoicing.spec, invoicing-n26.spec). Values carry the direction too,
      // so a filter never matches the other side.
      filterOptions() {
        const income = this.categoryOptions.map((o) => ({ value: `in:${o.value}`, label: o.label }));
        const names = inCategoryOrder(new Set(this.expenses.map((e) => e.category)));
        const expense = categoryOptions(names, this.expenseCategories).map((o) => ({ value: `out:${o.value}`, label: o.label }));
        const all = { value: 'all', label: 'All categories' };
        if (this.direction === 'in') return [all, ...income];
        if (this.direction === 'out') return [all, ...expense];
        const groups = [{ group: 'In', options: income }];
        if (expense.length) groups.push({ group: 'Out', options: expense });
        return [all, ...groups];
      },
      // A file that could not be read stays named after the dialog closes
      // (D2: a fold may hide detail, never a failure).
      // Transfers from PayPal the server left out of the N26 files (#9881).
      // "left out" is the rule; "skipped" stays zir own unticking (c61091).
      n26PayPalClause() {
        const n = (this.n26Summary && this.n26Summary.paypal_transfers) || 0;
        return n === 1
          ? '1 transfer from PayPal left out (its payments come in through PayPal)'
          : `${n} transfers from PayPal left out (their payments come in through PayPal)`;
      },
      // Moves between zir own account and a Space that the server left out
      // of a statement (system_3 #10541): the statement's analogue of the
      // PayPal clause above, kept short because the review dialog already
      // gave the full reason (design_agent c65358).
      n26SpaceTransferClause() {
        const n = (this.n26Summary && this.n26Summary.space_transfers) || 0;
        return n === 1
          ? '1 move between your account and a Space left out (your own money)'
          : `${n} moves between your account and your Spaces left out (your own money)`;
      },
      // A recognised file that read no transaction stays named after the
      // dialog closes, like a failure (design_agent c65358).
      // A file that read no rows is a recorded failure; the server says when
      // its kept copy goes, if one was kept (#10567).
      paypalCopyKept() {
        return copyKeptSentence(this.summary && this.summary.copy_expires_at);
      },
      n26UnreadableLine() {
        const files = (this.n26Summary && this.n26Summary.unreadable) || [];
        const n = files.length;
        return `${n} file${n === 1 ? '' : 's'} read no transaction: ${files.join(', ')}.`;
      },
      // system_3 #12294 (amending §3.142 Decision 5 and §3.160 Decision 2):
      // the count is every payer in the book with no client, not this
      // import's, and it says how many already match a client. A match is
      // the server's `same_client` (by name or PayPal email), or a name that
      // fits several clients (#12393, design_agent c76723).
      payersClause() {
        const n = this.payerCandidates.length;
        const matching = this.payerCandidates.filter((p) => p.same_client || p.matches_several).length;
        const rest = n - matching;
        if (n === 1) {
          return `1 payer in your book has no client yet: ${matching ? 'it matches a client in your client book' : 'it matches none'}.`;
        }
        const head = `${n} payers in your book have no client yet`;
        if (!rest) return `${head}: each matches a client in your client book.`;
        if (!matching) return `${head}: none matches a client in your client book.`;
        return `${head}: ${matching} ${matching === 1 ? 'matches' : 'match'} a client in your client book, ${rest} ${rest === 1 ? 'does' : 'do'} not.`;
      },
      n26FailureLine() {
        const failures = (this.n26Summary && this.n26Summary.failures) || [];
        const n = failures.length;
        const list = failures.map((f) => `${f.filename} (${f.reason})`).join(', ');
        return `${n} file${n === 1 ? '' : 's'} could not be read: ${list}.`;
      },
      // The PayPal file type, named on every PayPal line (§3.127 D4): what the
      // server read once it answered, otherwise the file the owner chose.
      paypalNoun() {
        if (this.summary && this.summary.format) return this.summary.format === 'xlsx' ? 'Excel file' : 'CSV';
        const f = this.pendingFile;
        const xlsx = f && (/\.xlsx$/i.test(f.name || '') || f.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        return xlsx ? 'Excel file' : 'CSV';
      },
      // The selected Transactions rows, in list order, by key.
      selectedRows() {
        return this.rows.filter((r) => this.selected.includes(r.key));
      },
      selectedPayments() {
        return this.selectedRows.filter((r) => r.direction === 'in');
      },
      selectedExpenses() {
        return this.selectedRows.filter((r) => r.direction === 'out');
      },
      // Money in and money out at once: Set category acts on one direction
      // at a time, because the two have different categories (§3.143
      // Decision 4).
      mixedSelection() {
        return this.selectedPayments.length > 0 && this.selectedExpenses.length > 0;
      },
      canSetCategory() {
        return this.selected.length > 0 && !this.mixedSelection;
      },
      // Money out offers zir expense categories: the server's list once
      // loaded, plus any zir rows carry, so a select opened before the list
      // arrives still offers the categories in view.
      // In the Edit expense dialog's order, the server's own, so one
      // category is never in two places in two lists (system_3 #11567, D5);
      // a category only the rows carry follows, in the order first seen.
      // Never one ze removed: Set category is a new choice for many rows,
      // and a removed category is not offered for a new choice (§3.161
      // Decision 5, system_3 #11580). So the fallback adds only a name zir
      // whole list, removed ones included, does not hold at all (design ack
      // c75159). Before the list has loaded the client cannot tell, and the
      // server's removed_category refusal is the guard.
      setCategoryOptions() {
        if (!this.selectedExpenses.length) return this.categoryOptions;
        const names = [...this.expenseCategoryNames];
        const known = new Set(this.expenseCategories.map((c) => c.name));
        for (const e of this.expenses) if (e.category && !names.includes(e.category) && !known.has(e.category)) names.push(e.category);
        return categoryOptions(names, this.expenseCategories);
      },
      // Zir live expense categories, in the one order (expenseCategories.js):
      // the ones offered for a new choice (§3.161 Decision 5).
      expenseCategoryNames() {
        return liveNames(this.expenseCategories);
      },
      // Not invoiceable: money out, or money in not marked Paid work.
      notPaidWorkRows() {
        return this.selectedRows.filter((r) => r.direction === 'out' || r.payment.category !== 'paid_work');
      },
      notPaidWork() {
        return this.notPaidWorkRows.length;
      },
      // One payment and nothing else: its primary shows alone at every width,
      // since both buttons would make the same single invoice (§3.173
      // Decision 50, amending §3.157 Decision 2; system_3 #12286).
      onePayment() {
        return this.selected.length === 1 && this.selectedPayments.length === 1;
      },
      // In the phone's bar the invoice row is drawn only while a payment is
      // selected: nothing there could make it act (§3.173 Decision 50; from
      // 640px §3.129 Decision 2 stands and the buttons stay, held).
      // Below 640px it is not drawn either while a ticked row is not Paid
      // work: no button could act, and the reason line stands in its place.
      // Keyed on the selection, never on a press in flight (design ack
      // c81378 item 7 on system_3 #12286). A Create held by a currency or a
      // draft leaves Generate enabled, so the row stays. Nor while a ticked
      // payment was refunded or reversed in full (design ack c91130 item 4
      // on system_3 #13056): both buttons are held for it too.
      barInvoices() {
        return this.narrow && this.selectedPayments.length > 0 && this.notPaidWork === 0 && this.nothingKeptRows.length === 0;
      },
      // While Remove is armed in the phone's bar no reason line is drawn:
      // the armed line and its consequence show alone (c81378 item 7).
      barArmed() {
        return this.narrow && this.confirmingRemove;
      },
      // The invoice reasons under the buttons. Not in the phone's bar while
      // Remove is armed, nor for a selection of both kinds: there Set
      // category's caption stands alone, since choosing one kind is the
      // first fix for both acts (design ruling c81385 on system_3 #12286).
      invoiceReasons() {
        return !this.barArmed && !(this.narrow && this.mixedSelection);
      },
      canCreate() {
        return this.selected.length > 0 && this.notPaidWork === 0 && this.nothingKeptRows.length === 0;
      },
      // Ticked payments with nothing kept and no live invoice (ruling 10):
      // the server refuses Create invoice and Generate invoices for them.
      nothingKeptRows() {
        return this.selectedPayments.filter((r) => !r.payment.invoice && this.keptNothing(r.payment));
      },
      // The ticked payments' currencies, sorted: one invoice holds one
      // (system_3 #12258), so Create invoice needs exactly one.
      selectedCurrencies() {
        return [...new Set(this.selectedPayments.map((r) => r.payment.currency || 'EUR'))].sort();
      },
      canCreateOne() {
        return this.canCreate && this.selectedCurrencies.length === 1 && this.onDraft === 0;
      },
      currencyCaption() {
        // One reason at a time: a payment on a draft is said first
        // (system_3 #12263), and this line follows once that is resolved.
        if (!this.canCreate || this.selectedCurrencies.length < 2 || this.onDraft) return '';
        const symbols = this.selectedCurrencies.map(currencySymbol);
        const list = `${symbols.slice(0, -1).join(', ')} and ${symbols[symbols.length - 1]}`;
        return `The ${this.selected.length} selected are in different currencies (${list}), so they cannot go on one invoice.`;
      },
      createDescribedBy() {
        // No line to point at while the invoice reasons are not drawn.
        if (!this.invoiceReasons) return undefined;
        if (this.createCaption) return 'create-invoice-hint';
        return this.currencyCaption ? 'create-currency-hint' : undefined;
      },
      // Ticked payments a draft already covers. A payment is on at most one
      // draft (system_3 #12263; the server answers payment_on_draft), so
      // Create invoice cannot act on them; Generate still opens the waiting
      // draft, so only Create is held.
      onDraft() {
        return this.selectedPayments.filter((r) => r.payment.invoice && r.payment.invoice.status === 'draft').length;
      },
      // How many drafts those are: the caption's noun follows the drafts, not
      // the payments (design_agent c76454 item 3).
      draftsInTheWay() {
        return new Set(this.selectedPayments.filter((r) => r.payment.invoice && r.payment.invoice.status === 'draft').map((r) => r.payment.invoice.id)).size;
      },
      // Create invoice is drawn: on a desktop unless one payment alone is
      // selected, and in the phone's bar only as "As 1 invoice", with two or
      // more ticked and a payment among them.
      createShown() {
        return this.narrow ? this.barPair : !this.onePayment;
      },
      // Why Create invoice and Generate invoices cannot act, in terms the
      // owner can fix from the panel (§3.114); neither quietly invoices the
      // Paid work subset (D13). One line for the pair: both are disabled for
      // the same reason, so both point at it (design_agent c71081 on #11506).
      createCaption() {
        const n = this.selected.length;
        if (n === 0) return 'Select transactions to set their category or remove them, or paid-work payments to invoice them.';
        // No payment selected: the phone's bar has no invoice row, so no
        // line; from 640px the held buttons say why (§3.173 Decision 50).
        if (!this.selectedPayments.length) {
          if (this.narrow) return '';
          const fact = n === 1 ? 'This transaction is money out.' : `The ${n} selected are money out.`;
          return `${fact} Only Paid work can be invoiced.`;
        }
        const k = this.notPaidWork;
        if (k) {
          // One payment alone: what enables it is its category, set from here.
          if (n === 1) return 'This payment is not Paid work. Set its category to Paid work to invoice it.';
          // The reason starts with the count, names the row when there is
          // one, and the hint says the buttons' own words (§3.173 Decision 50).
          const which = k === 1 ? `: ${reasonName(this.notPaidWorkRows[0])}` : '';
          const it = k === 1 ? 'it' : 'them';
          const hint = this.narrow ? `Deselect ${it} to invoice these.` : `Deselect ${it} to create or generate invoices.`;
          return `${k} of the ${n} selected ${k === 1 ? 'is' : 'are'} not Paid work${which}. ${hint}`;
        }
        // Then the refunded in full (system_3 #12350 ruling 10; the forms
        // for one payment and for the phone's bar: c91127).
        const g = this.nothingKeptRows.length;
        if (g) return nothingKeptCaption(g, n, this.narrow);
        // One reason at a time: the draft's comes once every ticked row is
        // Paid work, and only where Create invoice is drawn. It says the way
        // through the row's own "Draft" link, since a draft cannot gain a
        // payment (system_3 #12263; #12288: a "transaction", not a "row").
        const d = this.onDraft;
        if (!d || !this.createShown) return '';
        // In the phone's bar an armed Remove's line shows alone: both
        // together are three lines, past the bar's cap (c76454 item 4).
        if (this.narrow && this.confirmingRemove) return '';
        // One payment shows Generate alone, which opens its draft: nothing
        // is held, so nothing is said (§3.173 Decision 50).
        if (n === 1) return '';
        const drafts = this.draftsInTheWay;
        // All on one draft: they are on one invoice already (c76454 item 3).
        if (d === n && drafts === 1) return `The ${n} selected are already on one draft. Open it from its “Draft” link.`;
        const are = d === 1 ? 'is' : 'are';
        // The bar's shorter form, in two lines at 360px; "For 1 invoice" is
        // the held button's own words (c76454 items 1 and 2).
        if (this.narrow) {
          return drafts === 1
            ? `${d} of the ${n} ${are} on a draft. For 1 invoice, delete that draft from its “Draft” link.`
            : `${d} of the ${n} are on drafts. For 1 invoice, delete those drafts from their “Draft” links.`;
        }
        if (drafts === 1) {
          const from = d === 1 ? "that payment's “Draft” link" : 'one of their “Draft” links';
          return `${d} of the ${n} selected ${are} already on a draft. To put them on one invoice, delete that draft first: open it from ${from}.`;
        }
        return `${d} of the ${n} selected are already on drafts. To put them on one invoice, delete those drafts first: open each from its payment's “Draft” link.`;
      },
      // Below 640px the selection's actions are a bar at the bottom of the
      // screen, there only while a row is ticked (§3.157 Decision 2).
      barShown() {
        return this.narrow && this.selected.length > 0;
      },
      // In the phone's bar, two or more ticked rows offer the pair, with no
      // lead line (c81392 on system_3 #12286); one ticked row offers the
      // primary alone.
      barPair() {
        return this.barInvoices && this.selected.length > 1;
      },
      // Any import, hand entry or payers result showing in the status region.
      statusRegionBusy() {
        return Boolean(this.summary || this.n26Summary || this.manualSummary || this.payersSummary);
      },
      // How many invoices the review will show for this selection (Design
      // ack c71060): the ticked paid-work payments with no invoice yet, plus
      // those whose draft is waiting. One on an issued invoice is skipped by
      // the server and is not counted. 0 while a ticked row is not Paid work.
      generatable() {
        if (!this.canCreate) return 0;
        return this.selectedPayments.filter((r) => !r.payment.invoice || r.payment.invoice.status === 'draft').length;
      },
      // "Generate 3 invoices": one per ticked payment, which is what sets it
      // apart from "Create invoice from 3 payments" beside it.
      generateLabel() {
        const n = this.generatable;
        if (n === 1) return 'Generate invoice';
        return n ? `Generate ${n} invoices` : 'Generate invoices';
      },
      // Generate's own reason, the one case the pair's line does not cover:
      // every ticked payment is Paid work, and each is already on an issued
      // invoice.
      generateCaption() {
        return this.canCreate && !this.generatable ? 'Every selected payment already has an invoice.' : '';
      },
      pairHint() {
        const n = this.selected.length;
        // On a phone the pair's labels already say it.
        // Not while Create invoice is held, by two currencies or a draft:
        // its own line says why.
        if (this.narrow || !this.generatable || n < 2 || this.currencyCaption || this.onDraft) return '';
        return `Generate makes one invoice per payment. Create invoice puts all ${n} on one.`;
      },
      generateDescribedBy() {
        if (!this.invoiceReasons) return undefined;
        // The draft line is Create's alone: Generate still acts then.
        if (this.createCaption && !this.canCreate) return 'create-invoice-hint';
        if (this.generateCaption) return 'generate-hint';
        return this.pairHint ? 'generate-pair-hint' : undefined;
      },
      // The count in the trigger is what makes a one-pick bulk write safe
      // without a confirm step (design_agent c60951 rule 4).
      setCategoryPlaceholder() {
        const n = this.selected.length;
        // In the phone's bar the trigger sits beside Remove, where the long
        // form needs 216px and has 156px: "Set category (12)", the count in
        // the same form as "Remove (12)" (ruling c71232 on system_3 #11019).
        if (this.narrow && n) return `Set category (${n})`;
        return n ? `Set category of ${n} selected` : 'Set category of selected transactions';
      },
      // What the trigger is called when its visible text is the short form.
      setCategoryName() {
        return this.narrow && this.selected.length ? `Set category of ${this.selected.length} selected` : undefined;
      },
      // "Remove (N)", armed "Remove N rows" (§3.143 Decision 4).
      removeLabel() {
        const n = this.selected.length;
        if (this.confirmingRemove) return `Remove ${n} transaction${n === 1 ? '' : 's'}`;
        return n ? `Remove (${n})` : 'Remove';
      },
      // What else an armed Remove does: a payment on a draft comes off it,
      // as the server does on remove (aspirant-server invoicing_remove.go),
      // and the way back, since Restore puts it back on that draft (system_3
      // #12318 review point 6).
      removeConsequence() {
        return [this.removeDraftSentence, this.removeRowsSentence].filter(Boolean).join(' ');
      },
      removeDraftSentence() {
        const k = this.selectedPayments.filter((r) => r.payment.invoice && r.payment.invoice.status === 'draft').length;
        if (!k) return '';
        if (this.selected.length === 1) return 'It is also taken off its draft invoice. Restore puts it back.';
        if (k === this.selected.length) return 'They are also taken off their draft invoices. Restore puts them back.';
        return `${k} of them ${k === 1 ? 'is' : 'are'} also taken off ${k === 1 ? 'its draft invoice' : 'their draft invoices'}. Restore puts ${k === 1 ? 'it' : 'them'} back.`;
      },
      // A payment's rows go with it (system_3 #12350 ruling 11), said after
      // any draft sentence.
      removeRowsSentence() {
        if (!this.selectedPayments.some((r) => this.followers.has(r.payment.id))) return '';
        return this.selectedPayments.length === 1
          ? 'Refunds and reversals of the selected payment go with it.'
          : 'Refunds and reversals of the selected payments go with them.';
      },
      // The shown rows a checkbox can act on: not on an issued invoice
      // (§3.129 Decisions 4 and 6, design_agent c62100 on #10010).
      filtered() {
        return this.direction !== 'all' || this.categoryFilter !== 'all' || this.invoiceFilter !== 'all';
      },
      // The shown rows by the month the money moved, newest month first
      // (§3.145 Decision 1); `rows` is already newest day first.
      groups() {
        return groupByMonth(this.shown, (r) => r.paid_on);
      },
      // Open now: every month under a filter, else zir own choice, else the
      // newest month (§3.145 Decision 3, §3.17 R2 and R3).
      openKeys() {
        const newest = this.groups.length ? this.groups[0].key : '';
        return openGroupKeys(this.groups, {
          filtered: this.filtered,
          chosen: this.openGroups,
          chosenWhileFiltered: this.filterOpen,
          defaultOpen: (g) => g.key === newest,
        });
      },
      // The rows ze can see: a folded month's rows are not shown (§3.129).
      visibleRows() {
        return this.groups.filter((g) => this.openKeys.has(g.key)).flatMap((g) => g.rows.filter((r) => !r.line));
      },
      selectableShown() {
        return this.visibleRows.filter((r) => this.selectable(r));
      },
      // A payment in view whose category is text, because it is on an
      // invoice (system_3 #12317 ruling 2).
      onInvoiceShown() {
        return this.visibleRows.some((r) => r.payment && onInvoice(r.payment));
      },
      allShownSelected() {
        return this.selectableShown.length > 0 && this.selectableShown.every((r) => this.selected.includes(r.key));
      },
      someShownSelected() {
        return !this.allShownSelected && this.selectableShown.some((r) => this.selected.includes(r.key));
      },
      skippedReasons() {
        const reasons = (this.summary && this.summary.skipped_reasons) || {};
        return Object.entries(reasons).map(([key, count]) => ({ key, count, label: SKIP_REASON_LABELS[key] || key }));
      },
    },
    created() {
      // The armed "Remove (N)" (armedPress.js, system_3 #12313).
      this.removeArm = new ArmedPress(() => (this.confirmingRemove = false));
      // Only the newest read of each is used (system_3 #13701): the removed
      // rows, the payer offer and the expense categories.
      this.removedRead = latestRead();
      this.payersRead = latestRead();
      this.categoriesRead = latestRead();
      this.categoriesPending = false;
    },
    watch: {
      confirmingRemove(on) {
        if (!on) this.removeArm.disarm();
      },
      // A dialog that closes itself returns focus to what opened it (system_3
      // #12303 ruling 5). The import button was loading, so disabled, when
      // its dialog opened, and focus had already dropped to the page; the
      // modal restores that. At 390 the button may be folded away, and focus
      // goes to "Add or import".
      n26Open(open) {
        if (!open) focusIfDropped(this, ['n26Button', 'waysInSummary']);
      },
      paypalExpensesOpen(open) {
        if (!open) focusIfDropped(this, ['paypalButton', 'waysInSummary']);
      },
      // Every refetch of the lists (a save, an import, a restore) re-reads
      // the removed rows too, so the count and the view stay true.
      payments() {
        this.loadRemoved();
      },
      expenses() {
        this.loadRemoved();
      },
      // The review's line has been read once another result takes the status
      // region (a new tick clears it too, in `selected` below).
      statusRegionBusy(busy) {
        if (busy && this.reviewSummary) this.$emit('status-seen');
      },
      // The bar's height follows its content (a caption, an armed Remove, a
      // failure line), and the list's bottom padding follows the bar.
      barShown(shown) {
        this.watchBar(shown);
      },
      // A generation that went through leaves nothing ticked, like Create
      // invoice; one that failed keeps the ticks, so ze can press again.
      invoiceOpen(open, was) {
        if (open || !was || !this.invoiceReturnKey) return;
        this.$nextTick(() => {
          this.returnFocusToRow();
          // A change in the view reloads the rows; check once more after it.
          clearTimeout(this.invoiceReturnTimer);
          this.invoiceReturnTimer = setTimeout(() => {
            this.returnFocusToRow();
            this.invoiceReturnKey = null;
          }, 1500);
        });
      },
      generating(now, was) {
        if (!was || now) return;
        if (this.generatingRow === null && !this.generateError) this.selected = [];
        this.generatingRow = null;
      },
      // The selection never holds a row the owner cannot see (§3.25): a
      // filter change, a reload or a folded month unselects rows that left
      // the view (§3.145 Decision 5).
      visibleRows(rows) {
        const visible = new Set(rows.filter((r) => this.selectable(r)).map((r) => r.key));
        const kept = this.selected.filter((key) => visible.has(key));
        if (kept.length !== this.selected.length) this.selected = kept;
      },
      // Any change of filter starts every month open again (§3.17 R2), and
      // clearing the last one brings back zir folds from before.
      direction(d) {
        this.filterOpen = {};
        this.$nextTick(this.fitCategory);
        this.dropSavedLines();
        this.rowRefusal = null;
        // Money out has no invoice: the filter is not offered under Out.
        if (d === 'out') this.invoiceFilter = 'all';
      },
      categoryFilter() {
        this.filterOpen = {};
        this.$nextTick(this.fitCategory);
        this.dropSavedLines();
        this.rowRefusal = null;
      },
      invoiceFilter() {
        this.filterOpen = {};
        this.dropSavedLines();
        this.rowRefusal = null;
      },
      // After a save, an import or a restore: every month that holds a new
      // row, or a row whose date moved it there, opens, and the newest of
      // them is brought into view (§3.145 Decision 2). Compared against the
      // snapshot `changed()` took, so only this panel's own changes count,
      // and the two reloads that follow one change (payments, then
      // expenses) give the same answer.
      rows(now) {
        this.placeSavedLine(now);
        this.restoredBack(now);
        if (!this.revealFrom) return;
        const landed = landedRows(this.revealFrom, groupByMonth(now, (r) => r.paid_on), (r) => r.key);
        if (this.importPending) this.landedIn = monthSpanLabel(landed.map((l) => l.group));
        if (!landed.length) return;
        const open = { ...this.openGroups };
        for (const l of landed) open[l.group] = true;
        this.openGroups = open;
        if (landed.length <= this.revealCount) return;
        this.revealCount = landed.length;
        this.$nextTick(() => {
          // The newest landed row the current filter shows.
          const shown = new Set(this.shown.map((r) => r.key));
          const first = landed.find((l) => shown.has(l.key));
          const el = first && this.$el.querySelector(`[data-row-key="${first.key}"]`);
          if (el) el.scrollIntoView({ block: 'nearest' });
        });
      },
      // An armed Remove names a count; any change to the selection disarms
      // it, so the second press always removes what the label said.
      // A new tick also means the last review's line has been read.
      selected(keys) {
        this.confirmingRemove = false;
        if (keys.length && this.reviewSummary) this.$emit('status-seen');
      },
      // Set category's money-out options: zir full expense category list,
      // asked for once, the first time the selection holds money out. Never
      // with the panel, so an import makes no categories request
      // (invoicing.spec, invoicing-n26.spec).
      selectedExpenses(rows) {
        if (rows.length && !this.expenseCategoriesRequested) {
          this.expenseCategoriesRequested = true;
          this.loadExpenseCategories();
        }
      },
      // A category the new direction does not offer falls back to all.
      filterOptions(options) {
        const flat = options.flatMap((o) => o.options || [o]);
        if (!flat.some((o) => o.value === this.categoryFilter && !o.disabled)) this.categoryFilter = 'all';
      },
    },
    mounted() {
      // The Book's "Review them" opens this tab on In plus Uncategorised
      // (§3.143 Decision 7). Direction first: the category options follow it.
      if (this.initialFilter) {
        this.direction = this.initialFilter.direction;
        this.categoryFilter = this.initialFilter.category;
      }
      this.loadRemoved();
      // Seven columns do not fit a phone: below 640px the same rows render
      // as stacked cards, so the selects stay on screen without a sideways
      // scroll.
      this.narrowQuery = window.matchMedia('(max-width: 640px)');
      this.narrow = this.narrowQuery.matches;
      this.onNarrowChange = (e) => {
        this.narrow = e.matches;
        this.$nextTick(this.fitCategory);
      };
      this.narrowQuery.addEventListener('change', this.onNarrowChange);
    },
    beforeUnmount() {
      this.removeArm.disarm();
      if (this.narrowQuery) this.narrowQuery.removeEventListener('change', this.onNarrowChange);
      this.watchBar(false);
      this.watchFilters(null);
    },
    methods: {
      // The filter row is drawn only once there are rows, so it is watched
      // through a function ref: its width (a phone turned, the scrollbar
      // coming and going) decides whether a set category fits beside the
      // strip (system_3 #12293).
      watchFilters(el) {
        if (el === this.filtersEl) return;
        if (this.filtersObserver) {
          this.filtersObserver.disconnect();
          this.filtersObserver = null;
        }
        this.filtersEl = el || null;
        if (el && typeof ResizeObserver !== 'undefined') {
          this.filtersObserver = new ResizeObserver(() => this.fitCategory());
          this.filtersObserver.observe(el);
        }
        if (el) this.$nextTick(this.fitCategory);
      },
      fitCategory() {
        const own = this.categoryNeedsOwnLine();
        if (own !== this.categoryOwnLine) this.categoryOwnLine = own;
      },
      // Measured, not guessed: the set value's whole text in the trigger's
      // own font, plus the trigger's padding, border, gap and caret, against
      // the room beside the strip. The text is measured on a canvas, so the
      // answer is the same whether the select is beside the strip (and may
      // cut) or on its own line (and may wrap).
      categoryNeedsOwnLine() {
        const box = this.filtersEl;
        if (!this.narrow || this.categoryFilter === 'all' || !box) return false;
        const strip = box.querySelector('.direction');
        const trigger = box.querySelector('.filter--category .select__trigger');
        const value = trigger && trigger.querySelector('.select__value');
        if (!strip || !value) return false;
        const v = getComputedStyle(value);
        const t = getComputedStyle(trigger);
        if (!this.measureCtx) this.measureCtx = document.createElement('canvas').getContext('2d');
        const ctx = this.measureCtx;
        ctx.font = `${v.fontStyle} ${v.fontWeight} ${v.fontSize} ${v.fontFamily}`;
        if ('letterSpacing' in ctx) ctx.letterSpacing = v.letterSpacing === 'normal' ? '0px' : v.letterSpacing;
        const text = ctx.measureText(value.textContent.trim()).width;
        const caret = trigger.querySelector('.select__caret');
        const px = (x) => parseFloat(x) || 0;
        const chrome =
          px(t.paddingLeft) + px(t.paddingRight) + px(t.borderLeftWidth) + px(t.borderRightWidth) +
          (caret ? px(t.columnGap) + caret.getBoundingClientRect().width : 0);
        const needed = Math.max(text + chrome, px(t.minWidth));
        const room = box.clientWidth - strip.getBoundingClientRect().width - px(getComputedStyle(box).columnGap);
        return Math.ceil(needed) > Math.floor(room);
      },
      // A count names its noun (system_3 #12277 ruling 2, §3.145 Decision 4).
      transactionCount(n) {
        return `${n} ${n === 1 ? 'transaction' : 'transactions'}`;
      },
      // Any click inside the fold, its summary included, freezes the state it
      // shows now; a toggle that differs from it is the person's own.
      onFoldClick() {
        if (this.foldTouched) return;
        this.foldUserOpen = this.foldOpen;
        this.foldTouched = true;
      },
      // `toggle` also fires when Vue sets `open` itself; that one matches
      // foldOpen and changes nothing.
      onFoldToggle(event) {
        if (!this.narrow) return;
        const open = event.target.open;
        if (open === this.foldOpen) return;
        this.foldTouched = true;
        this.foldUserOpen = open;
      },
      // The removed rows for the count, the ghost and the view. A failed read
      // shows no ghost and leaves the list as it is. It also leaves the
      // removed rows as they were, so an open view is never emptied, or
      // closed, by a read that failed (system_3 #12289 amendment 1). The view
      // closes itself when it holds nothing (`closeRemovedEmpty`).
      // Every refetch starts one, often two at once: only the newest answer
      // is used, so an older one cannot put a restored row back (#13701).
      async loadRemoved() {
        const current = this.removedRead.start();
        const [p, e] = await Promise.allSettled([listRemovedPayments(), listRemovedExpenses()]);
        if (!current()) return;
        if (p.status === 'fulfilled') this.removedPayments = p.value.filter((r) => r.removed_at);
        if (e.status === 'fulfilled') this.removedExpenses = e.value.filter((r) => r.removed_at);
        this.removedReadFailed = p.status !== 'fulfilled' || e.status !== 'fulfilled';
        // Lines whose rows changed state elsewhere settle (#12301 review point 4).
        if (!this.removedReadFailed) this.settleLines();
      },
      // The rows a restore or a delete went through for leave the removed
      // view at once, whether or not the reread after it succeeds.
      dropRemoved(keys) {
        // The write's own answer is newer than a read still on its way.
        this.removedRead.cancel();
        const gone = new Set(keys);
        this.removedPayments = this.removedPayments.filter((r) => !gone.has(`p${r.id}`));
        this.removedExpenses = this.removedExpenses.filter((r) => !gone.has(`e${r.id}`));
      },
      // The removed view holds no transaction of its kind and no line, so it
      // closes, and focus goes to the first row of the list (#12289 ruling
      // 4, amendment 1): its first control that a keyboard reaches.
      closeRemovedEmpty() {
        if (!this.removedOpen) return;
        this.removedOpen = false;
        this.$nextTick(() => {
          const row = [...this.$el.querySelectorAll('[data-row-key]')].find((el) => el.offsetParent !== null);
          const target =
            row &&
            [...row.querySelectorAll('input, button, a[href], [tabindex]')].find(
              (el) => !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null && !el.closest('[aria-hidden="true"]'),
            );
          if (target) target.focus();
        });
      },
      // From the ghost ('all'), a payment clause on an import line ('in') or
      // an expense clause ('out'; c66316 on system_3 #10633).
      openRemoved(direction) {
        this.removedDirection = direction;
        this.removedOpen = true;
      },
      writtenDay,
      formatMoney,
      payersSavedLine,
      showRemovedLabel,
      // The Book counts this row (bookSelection.js). Unread, no row is flagged.
      inBook(row) {
        if (row.follows) return !this.bookSelection || (this.paymentCounts(row.follows) && row.changeCents !== 0);
        const source = row.payment || row.expense;
        if (!source) return true;
        return countsInBook(this.bookSelection, { direction: row.direction, category: source.category, kind: row.payment ? row.payment.kind : undefined });
      },
      // The import line's clauses for rows matching a removed or a deleted
      // record (design_agent c66225). Printed only when non-zero. "restore it
      // on Transactions" becomes the link to the removed view when that view
      // ships (system_3 #10633); a deleted row can never come back, so its
      // clause has nothing to link to.
      removedClause(n) {
        return `${n} removed earlier: restore it on Transactions`;
      },
      deletedClause(n) {
        return `${n} deleted earlier`;
      },
      // The expense sentence, zero parts left out: "1 expense added to your
      // book · 1 removed earlier: restore it on Transactions · 1 deleted
      // earlier". With none added it opens "Expenses:" instead, so no zero
      // is printed (c66307).
      expenseParts({ added, removed, deleted }) {
        const parts = [];
        if (added) parts.push({ key: 'added', text: `${added} expense${added === 1 ? '' : 's'} added to your book` });
        if (removed) parts.push({ key: 'removed', count: removed, text: this.removedClause(removed) });
        if (deleted) parts.push({ key: 'deleted', text: this.deletedClause(deleted) });
        return parts;
      },
      methodLabel(row) {
        return METHOD_LABELS[row.method] || row.method;
      },
      // "By hand" is on the date line; this line adds how and the reference.
      // How a hand-entered payment was paid, then its reference: two facts
      // of the row's muted line (system_3 #14324).
      manualFacts(p) {
        return p.reference ? [this.methodLabel(p), p.reference] : [this.methodLabel(p)];
      },
      // §3.140 Decision 2: money out carries a minus sign as well as its ink.
      signedAmount(row) {
        const amount = formatMoney(row.amount_cents, row.currency);
        return row.direction === 'out' ? `-${amount}` : amount;
      },
      // Whether the Book counts a payment (§3.143 Decision 3); true unread.
      paymentCounts(p) {
        return countsInBook(this.bookSelection, { direction: 'in', category: p.category, kind: p.kind });
      },
      // A row that counts for less than its amount says how much
      // (system_3 #12350 ruling 6): "In the Book for €90.00".
      bookPartText(row) {
        if (!row.follows || !this.bookSelection || !this.inBook(row)) return '';
        const part = Math.abs(row.changeCents);
        return part < row.amount_cents ? `In the Book for ${formatMoney(part, row.currency)}` : '';
      },
      // Ruling 7's lines on a payment's row: what happened to it, and while
      // its rows take back more than it, the sentence that says so.
      followLine(p) {
        const rows = this.followers.get(p.id);
        return rows ? paymentLine(p, rows) : '';
      },
      followOverLine(p) {
        const rows = this.followers.get(p.id);
        return rows ? overLine(p, rows, !this.bookSelection || this.paymentCounts(p)) : '';
      },
      // A checkbox acts on any expense, and on a payment no issued invoice
      // covers (§3.129 Decisions 4 and 6, §3.143 Decision 4): every action
      // on the selection would be refused for an issued invoice's payment.
      selectable(row) {
        if (row.line || row.follows) return false;
        return row.direction === 'out' || !row.payment.on_issued_invoice;
      },
      // A payment's invoice state (system_3 #11020, design ack c73490 item
      // 1): a live invoice wins, whatever the category; with none, Paid work
      // and Uncategorised are 'none' ("Not invoiced": an invoice can follow),
      // and every other category, and the PayPal transfer into N26, is
      // 'not_needed'.
      // The phone card's state ends its category line when the card has no
      // live invoice and no Generate button (design ruling c73504 item 1).
      cardStateOnCategoryLine(row) {
        const p = row.payment;
        return Boolean(p) && !row.invoice && !this.isPayPalTransferIntoN26(p) && !this.canGenerateRow(row);
      },
      invoiceStateText(payment) {
        return this.invoiceStateOf(payment) === 'none' ? 'Not invoiced' : 'No invoice needed';
      },
      invoiceStateOf(payment) {
        const s = invoiceState(payment);
        if (s !== 'none') return s;
        if (this.isPayPalTransferIntoN26(payment)) return 'not_needed';
        // Refunded or reversed in full, with no live invoice: nothing to
        // invoice (system_3 #12350 ruling 10).
        if (this.keptNothing(payment)) return 'not_needed';
        return payment.category === 'paid_work' || payment.category === 'uncategorised' ? 'none' : 'not_needed';
      },
      // Mirrors the server's isPayPalTransferIntoN26 (invoicing_n26.go):
      // an N26 row whose payer is PayPal. The PayPal payments it sums are
      // the paid work, so the transfer itself can never be (#9940-A1,
      // operator c61402).
      // The desktop row's muted line (system_3 #12275 ruling 2): a
      // hand-entered payment's method and reference, then the client only
      // when it is not the payer ("the same" by §3.142 Decision 4, as #12287
      // rules for the card) or is missing. A row whose payer is its client
      // prints the name once. A client with a namesake is always written,
      // by its label, since the payer's name alone cannot say which of them
      // it is (system_3 #12393-B1).
      rowDetail(payment) {
        const parts = [];
        if (payment.entry === 'manual') parts.push({ test: 'payment-manual', facts: this.manualFacts(payment) });
        const c = this.clientOf(payment);
        const written = c ? this.clientWritten(c, payment) : null;
        if (!c) parts.push({ test: 'row-client', facts: ['No client'] });
        else if (written !== null) parts.push({ test: 'row-client', facts: [`Client: ${written}`] });
        return parts;
      },
      // The card's client (system_3 #12287): "no client" when none is
      // linked, null when the client is the payer, so the card names the
      // payer once, as the desktop row does. A namesake is written by its
      // label, even when its name is the payer's (#12393-B1).
      cardClient(payment) {
        const c = this.clientOf(payment);
        return c ? this.clientWritten(c, payment) : 'no client';
      },
      // A linked client as the row writes it: its label when it has a
      // namesake, else its name, or null when that name is the payer's.
      clientWritten(c, payment) {
        if (this.clientLabelMap.has(c.id)) return labelOf(c, this.clientLabelMap);
        return namesAreSame(c.name, payment.sender_name) ? null : c.name;
      },
      // The client "Paid by" just added, by its label once the book holds it
      // (#12393-B1): the server's "the same" keeps a hidden character that
      // "read alike" drops, so even a new client can have a namesake.
      addedClientText(summary) {
        const c = this.clients.find((x) => x.id === summary.client_id);
        return c ? labelOf(c, this.clientLabelMap) : summary.client_name;
      },
      // The payment's linked client in the book, or null. A client with no
      // name counts as none, as before.
      clientOf(payment) {
        const c = payment.client_id ? this.clients.find((x) => x.id === payment.client_id) : null;
        return c && c.name ? c : null;
      },
      onInvoice(payment) {
        return onInvoice(payment);
      },
      isPayPalTransferIntoN26(row) {
        return row.source === 'n26' && (row.sender_name || '').toLowerCase().includes('paypal');
      },
      // An expense row's options: the dialog's list, with the row's own value
      // added at the end when it is not among them, as the dialog adds it, so
      // the select always shows what is stored (§3.69). Before the list has
      // loaded, the row's value alone.
      expenseOptionsFor(expense) {
        const names = [...this.expenseCategoryNames];
        if (expense.category && !names.includes(expense.category)) names.push(expense.category);
        return categoryOptions(names, this.expenseCategories);
      },
      // A row's controls are named by rowRef (#11567, #12257).
      categoryNameFor(row) {
        return `Category for ${this.rowRef(row)}`;
      },
      // How a control names its row: its shown reference, or else its date
      // and "who · what" (#11567, #12257; ledgerRows.js rowName).
      rowRef(row) {
        return rowName(row);
      },
      // "Open draft for <row>", "Open invoice 2026-003", and for an issued
      // invoice with no number "Open invoice for <row>" (design ack c71992).
      invoiceLinkName(row) {
        const inv = row.payment && row.payment.invoice;
        if (inv && inv.status === 'issued' && inv.invoice_number) return `Open invoice ${inv.invoice_number}`;
        if (inv && inv.status === 'issued') return `Open invoice for ${this.rowRef(row)}`;
        return `Open draft for ${this.rowRef(row)}`;
      },
      // Opens the row's invoice in the page's invoice view, as the Invoices
      // tab does. The tab stays Transactions.
      openRowInvoice(row) {
        const inv = row.payment && row.payment.invoice;
        if (!inv || !inv.id || this.generating || this.creating || this.removing) return;
        this.invoiceReturnKey = row.key;
        this.$emit('open-invoice', inv.id);
      },
      // After the invoice view closes: the modal has put focus back on the
      // link if it is still in the page. If the link went (a draft deleted,
      // or a re-render after a change), the row's link or, failing that, its
      // Edit takes focus. Runs again once after the next load, which may
      // replace the row.
      returnFocusToRow() {
        const key = this.invoiceReturnKey;
        if (!key || typeof document === 'undefined') return;
        const active = document.activeElement;
        if (active && active !== document.body && document.contains(active)) return;
        const shown = (sel) => [...this.$el.querySelectorAll(sel)].find((el) => el.offsetParent !== null);
        const scope = `[data-row-key="${key}"]`;
        const target = shown(`${scope} [data-test="row-invoice"]:not(:disabled)`) || shown(`${scope} [data-test="payment-edit"]`);
        if (target) target.focus();
      },
      // The list loads the first time an expense's select opens. A failed load
      // leaves the select on the row's value and says so; the next open tries
      // again.
      async ensureExpenseCategories() {
        if (this.expenseCategoriesRequested) return;
        this.expenseCategoriesRequested = true;
        const current = this.categoriesRead.start();
        this.categoriesPending = true;
        try {
          const list = await listExpenseCategories();
          if (!current()) return;
          this.expenseCategories = list;
        } catch {
          if (!current()) return;
          this.expenseCategoriesRequested = false;
          this.rowError = 'Your categories could not be loaded. Try again by opening the list.';
        } finally {
          if (current()) this.categoriesPending = false;
        }
      },
      // As a payment's: saved on change, the row's select disabled while it
      // saves, a refusal said on the tab's error line, and the reload puts the
      // select back to what is stored.
      async patchExpenseCategory(expense, category) {
        if (!category || category === expense.category) return;
        this.rowError = '';
        const key = `e${expense.id}`;
        this.saving = new Set([...this.saving, key]);
        try {
          this.emitSaved('expenses', await patchExpense(expense.id, { category }));
        } catch (err) {
          this.rowError = refusalOf(errorOf(err), { form: 'expense' }).text;
        } finally {
          const next = new Set(this.saving);
          next.delete(key);
          this.saving = next;
          this.changed();
        }
      },
      categoryOptionsFor(row) {
        if (!this.isPayPalTransferIntoN26(row)) return this.categoryOptions;
        return this.categoryOptions.map((o) => (o.value === 'paid_work' ? { ...o, disabled: true } : o));
      },
      openEdit(payment) {
        this.editPayment = payment;
        this.editOpen = true;
      },
      // Ruling 5's line for one row: the payment as the list shows it and the
      // row's own day, then what the Book counts of the row as the import
      // found it, then its issued invoice. The payer's name comes from the
      // file: text interpolation only.
      rowLineText(l) {
        const p = l.payment;
        const gross = formatMoney(p.gross_cents, p.currency);
        const amount = formatMoney(l.amount_cents, l.currency || p.currency);
        const from = p.sender_name ? ` from ${p.sender_name}` : '';
        const paidOn = writtenDay(p.paid_on);
        const day = writtenDay(l.paid_on);
        const returned = l.kind === REVERSAL_RETURNED;
        const verb = l.kind === REFUND_PAID ? 'refunded' : 'reversed';
        let first;
        if (returned) first = `${amount} was returned to you on ${day} after a reversal of the payment of ${gross}${from}, ${paidOn}.`;
        else if (l.amount_cents < p.gross_cents) first = `${amount} of ${gross}${from}, ${paidOn}, was ${verb} on ${day}.`;
        else if (l.amount_cents === p.gross_cents) first = `${gross}${from}, ${paidOn}, was ${verb} in full on ${day}.`;
        else first = `${amount} was ${verb} on ${day} for the payment of ${gross}${from}, ${paidOn}.`;
        const parts = [first, this.rowBookSentence(l)];
        if (l.invoice) parts.push(`It is on invoice ${l.invoice.invoice_number}.`);
        return parts.filter(Boolean).join(' ');
      },
      // Ruling 5's second sentence, by the server's reading of the row in the
      // Book (ruling 3): the first state that fits.
      rowBookSentence(l) {
        const b = l.book || {};
        const counted = formatMoney(b.counted_cents || 0, l.currency || l.payment.currency);
        const returned = l.kind === REVERSAL_RETURNED;
        switch (b.state) {
          case 'payment_removed':
            return 'Its payment is removed, so neither is in the Book.';
          case 'payment_not_counted':
            return 'It is not in the Book until its payment is.';
          case 'full':
            return 'The Book counts it on that day.';
          case 'part':
            if (!returned) return `The Book counts ${counted} of it: the rest is more than the payment brought in. Check it in PayPal.`;
            return b.over_before
              ? `The Book counts ${counted} of it: the refunds and reversals before it came to more than the payment.`
              : `The Book counts ${counted} of it: no more than that was reversed in your book.`;
          case 'none':
            if (!returned) return 'The Book counts none of it: the payment was already taken back in full. Check it in PayPal.';
            return b.over_before
              ? 'The Book counts none of it: the refunds and reversals before it came to more than the payment.'
              : 'The Book counts none of it: no reversal of this payment is left to return in your book.';
          default:
            return '';
        }
      },
      // The payment as the list holds it, for its Edit dialog: none while it
      // is removed (ruling 5: a removed payment's line has no door). A
      // payment this same import stored is there once the list has reloaded.
      rowPayment(l) {
        if (l.payment.removed) return null;
        return this.payments.find((p) => p.id === l.payment.id) || null;
      },
      async openExpenseEdit(expense) {
        this.editExpense = expense;
        this.expenseEditOpen = true;
        await this.loadExpenseCategories();
      },
      // "Open" on a hand entry's look-alike question (system_3 #12295): the
      // row as this list holds it, which carries its invoice, else as the
      // server sent it.
      openLookAlike(payment) {
        this.openEdit(this.payments.find((p) => p.id === payment.id) || payment);
      },
      openExpenseLookAlike(expense) {
        this.openExpenseEdit(this.expenses.find((e) => e.id === expense.id) || expense);
      },
      // "Receipt" or "Add receipt", from the list's has_receipt (system_3
      // #11791, design spec on #11630). The dialog's `changed` refetches the
      // list, so the label follows an attach or a remove.
      receiptLabel(row) {
        return receiptButtonLabel(row.expense);
      },
      // The dialog's lead names the expense as the Book's does: its day, its
      // amount and who it went to.
      openReceipt(row) {
        this.receiptExpenseId = row.expense.id;
        this.receiptExpenseLabel = `${writtenDay(row.paid_on)} · ${formatMoney(row.amount_cents, row.currency)}${row.who ? ` · ${row.who}` : ''}`;
        this.receiptOpen = true;
      },
      // A phone card's body opens its row's dialog (§3.143 Decision 5); its
      // own controls (checkbox, selects, buttons) keep their own job.
      // The card's body button (system_3 #11661): its name says what it
      // opens, and its press opens it. The card's own tap handler below
      // skips buttons, so a press opens the dialog once.
      cardBodyName(row) {
        if (row.follows) return followsDoorName(row);
        const what = row.payment ? 'payment' : 'expense';
        return `${this.doorWord(row)} ${what} for ${this.rowRef(row)}`;
      },
      // A row's door says what it does (ledgerRows.js, shared with the Book).
      doorWord,
      openCard(row) {
        if (row.follows) this.openEdit(row.follows);
        else if (row.payment) this.openEdit(row.payment);
        else if (row.expense) this.openExpenseEdit(row.expense);
      },
      onCardTap(row, event) {
        if (!row.payment && !row.expense && !row.follows) return;
        if (event.target.closest('button, input, select, label, a, [role="combobox"], [role="listbox"], [role="option"], .select')) return;
        // The invoice line holds only the invoice's link: a tap beside it
        // opens nothing, rather than the card (system_3 #11568).
        if (event.target.closest('.invoice-line')) return;
        if (row.follows) this.openEdit(row.follows);
        else if (row.payment) this.openEdit(row.payment);
        else this.openExpenseEdit(row.expense);
      },
      onFileChosen(event) {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        // "Import PayPal file" is looser than the formats it reads, and the
        // owner may hold PayPal's PDF statement: refuse anything but a CSV or
        // an .xlsx before sending it, and say what to bring (design_agent
        // c60973 on system_3 #9873; §3.127 Decision 5).
        if (!/\.(csv|xlsx)$/i.test(file.name || '')) {
          this.summary = null;
          this.n26Summary = null;
          this.manualSummary = null;
          this.payersSummary = null;
          this.needsDateOrder = false;
          this.importError = PAYPAL_WRONG_FILE;
          if (this.$refs.fileInput) this.$refs.fileInput.value = '';
          return;
        }
        this.pendingFile = file;
        this.runImport('');
      },
      reimport(order) {
        if (this.importing) return;
        this.dateOrderPressed = order;
        this.runImport(order);
      },
      // N26 import, step one: the server reads the PDFs and stores nothing;
      // the dialog then lets the owner confirm or skip each row.
      async onN26Chosen(event) {
        const files = [...((event.target && event.target.files) || [])];
        if (this.$refs.n26Input) this.$refs.n26Input.value = '';
        if (!files.length) return;
        this.importError = '';
        this.summary = null;
        this.n26Summary = null;
        this.manualSummary = null;
        this.payersSummary = null;
        this.payersRead.cancel();
        this.payerCandidates = [];
        if (files.length > N26_MAX_FILES) {
          // The server's per-request cap counts CSVs the same as PDFs
          // (aspirant-server invoicing_n26.go maxN26FilesPerRequest).
          this.importError = `Choose at most ${N26_MAX_FILES} files at a time.`;
          return;
        }
        // The proxy cuts a request over 25 MB, which reads as no answer at
        // all; a set that large is refused before it is sent (system_3
        // #12300 ruling 5).
        if (files.reduce((sum, f) => sum + f.size, 0) > PROXY_MAX_BYTES) {
          this.importError = refusalOf({ status: 413, code: '' }, { files: files.length }).text;
          return;
        }
        this.n26Parsing = true;
        try {
          this.n26Files = await parseN26PDFs(files);
          this.n26Open = true;
        } catch (err) {
          this.importError = refusalOf(errorOf(err), { form: 'n26', files: files.length }).text;
        } finally {
          this.n26Parsing = false;
        }
      },
      // The page refetches its lists, the Book's expenses among them, on
      // 'changed'. An expense added in either review must trigger it, or the
      // Book tab shows it only after a reload (system_3 #10432).
      onPayPalExpensesDone(result) {
        this.paypalExpensesAdded = (result && result.confirmed) || 0;
        this.paypalExpensePrior = {
          removed: (result && result.removed_earlier) || 0,
          deleted: (result && result.deleted_earlier) || 0,
        };
        if (this.paypalExpensesAdded) this.importChanged(true);
      },
      onN26Imported(summary) {
        this.n26Summary = summary;
        this.manualSummary = null;
        this.payersSummary = null;
        // The summary is about this import: one that stored no payment
        // offers no payers (system_3 #12294). Clients' "Add from payments"
        // stays the standing way in (§3.160 Decision 2).
        if (summary.imported) {
          this.refreshPayerCandidates();
        } else {
          this.payersRead.cancel();
          this.payerCandidates = [];
        }
        if (summary.imported || summary.expenses_added) this.importChanged();
      },
      // The offer is optional: a failed read shows no clause and no button,
      // and the list itself is unaffected.
      // Only the newest read is used; a new import, or a save of the payers,
      // clears the offer and drops a read still on its way (#13701).
      async refreshPayerCandidates() {
        const current = this.payersRead.start();
        try {
          const { payers, leftOut } = await listPayerCandidates();
          if (!current()) return;
          this.payerCandidates = payers;
          this.payerLeftOut = leftOut;
        } catch (err) {
          if (!current()) return;
          this.payerCandidates = [];
          this.payerLeftOut = {};
        }
      },
      onPayersSaved(result) {
        this.summary = null;
        this.n26Summary = null;
        this.manualSummary = null;
        this.payersSummary = { clients_added: result.clients_added || 0, payments_linked: result.payments_linked || 0 };
        this.payersRead.cancel();
        this.payerCandidates = [];
        this.changed();
      },
      // §3.142 Decision 1: one line in the shared import-state region, same
      // "one summary shows at a time" rule as the two imports (§3.127
      // Decision 4). `client` is only present when the save also added a
      // payer (Decision 3).
      // Categories load when the expense dialog opens, never with the panel:
      // an import must make no categories request (invoicing.spec,
      // invoicing-n26.spec), and most visits never open this dialog.
      async openExpense() {
        this.expenseOpen = true;
        await this.loadExpenseCategories();
      },
      // A Remove or Restore in the expense dialog: the category as the server
      // now has it, in place, so every select on the page follows at once
      // (§3.161 Decision 4).
      //
      // The write's answer is newer than a category read still on its way,
      // so that read is dropped, and a fresh one takes its place: it may have
      // been the list's first (design c87046 on #13701).
      onCategoryUpdated(category) {
        this.expenseCategories = withCategory(this.expenseCategories, category);
        if (this.categoriesPending) this.loadExpenseCategories({ replacing: true });
      },
      // `replacing`: a read in place of one a write dropped. If it fails, the
      // next open of a select reads again.
      async loadExpenseCategories({ replacing = false } = {}) {
        const current = this.categoriesRead.start();
        this.categoriesPending = true;
        try {
          const list = await listExpenseCategories();
          if (!current()) return;
          this.expenseCategories = list;
        } catch {
          if (!current()) return;
          if (replacing) this.expenseCategoriesRequested = false;
          // The dialog's category select is empty, and Set category offers
          // the categories zir rows carry; the server still refuses an
          // unknown category, so nothing wrong can be stored.
        } finally {
          if (current()) this.categoriesPending = false;
        }
      },
      // `outcome` says what became of a receipt picked at entry (system_3
      // #11510): attached, failed with the server's reason, or none picked.
      onExpenseSaved(outcome) {
        this.summary = null;
        this.n26Summary = null;
        this.payersSummary = null;
        const receipt = (outcome && outcome.receipt) || 'none';
        // The reason is a sentence of its own, full stop included
        // (system_3 #12300), so it is shown as it comes.
        const reason = String((outcome && outcome.reason) || 'The server gave no reason.');
        const counted = (outcome && outcome.counted) || '';
        this.manualSummary = { expense: true, receipt, reason, counted };
        this.changed();
      },
      onManualSaved({ payment, client }) {
        this.summary = null;
        this.n26Summary = null;
        this.payersSummary = null;
        const line = {
          gross_cents: payment.gross_cents,
          currency: payment.currency,
          sender_name: payment.sender_name,
          client_name: client ? client.name : '',
          client_id: client ? client.id : null,
          followers: 0,
        };
        this.manualSummary = line;
        // The reactive proxy, as `this.manualSummary` reads back: the count
        // lands only while this save's line is still the one shown.
        this.countFollowers(payment, this.manualSummary);
      },
      // A PayPal payment entered by hand with PayPal's id as its reference
      // picks up the refunds and reversals stored before it (system_3
      // #12350, ruling 5). Only such a payment can be followed, so no other
      // save asks. Read after the save, so the server's own look-up decides;
      // if the read fails the line just leaves the count out.
      async countFollowers(payment, line) {
        if (payment.method !== 'paypal' || !payment.reference) return;
        let rows;
        try {
          rows = await listPayPalRows();
        } catch {
          return;
        }
        const n = rows.filter((r) => r.payment_id === payment.id).length;
        if (n && this.manualSummary === line) this.manualSummary = { ...line, followers: n };
      },
      // An import already in flight drops a second press, whatever the
      // buttons look like (system_3 #12322 ruling 3).
      async runImport(dateOrder) {
        if (this.importing) return;
        this.importing = true;
        this.importError = '';
        this.summary = null;
        this.n26Summary = null;
        this.manualSummary = null;
        this.payersSummary = null;
        this.payersRead.cancel();
        this.payerCandidates = [];
        this.paypalExpensesAdded = 0;
        this.paypalExpensePrior = { removed: 0, deleted: 0 };
        this.paypalRows = { lines: [], unmatched: 0, asExpense: 0 };
        try {
          const { summary, expenseCandidates, paypalRows } = await importPayPalCSV(this.pendingFile, dateOrder);
          this.summary = summary;
          this.paypalRows = paypalRows;
          this.needsDateOrder = false;
          // As for N26: an import that stored no payment offers no payers.
          if (summary.imported) this.refreshPayerCandidates();
          this.importChanged();
          // Offer the outgoing payments only when one is new to the book. A
          // refund or reversal of a payment is never a candidate: the import
          // stores it beside its payment (system_3 #12350, ruling 4).
          this.paypalExpenseCandidates = expenseCandidates;
          this.paypalExpensesOpen = expenseCandidates.some((row) => !row.already_imported);
        } catch (err) {
          const failure = errorOf(err);
          if (failure.code === 'date_order_ambiguous') {
            this.needsDateOrder = true;
          } else {
            // In zir words, by the server's code (system_3 #12300 c77188
            // group 4); the kept copy's sentence follows (#10567).
            const kept = copyKeptSentence(failure.copyExpiresAt);
            const line = refusalOf(failure, { form: 'paypal' }).text;
            this.importError = kept ? `${line} ${kept}` : line;
          }
        } finally {
          this.importing = false;
          this.dateOrderPressed = '';
          if (this.$refs.fileInput) this.$refs.fileInput.value = '';
        }
      },
      // Records only zir own toggles: a change the page made itself (a
      // filter, a default) already matches what `openKeys` says. Zir toggle
      // also ends the reveal, so a late reload cannot reopen what ze closed.
      onGroupToggle(key, event) {
        const open = event.target.open;
        if (open === this.openKeys.has(key)) return;
        this.revealFrom = null;
        if (this.filtered) this.filterOpen = { ...this.filterOpen, [key]: open };
        else this.openGroups = { ...this.openGroups, [key]: open };
      },
      // Every change this panel reports goes through here: it notes where
      // each row is now, so the reload can open the months rows land in.
      snapshotRows() {
        this.revealFrom = new Map(this.rows.map((r) => [r.key, monthKey(r.paid_on)]));
        this.revealCount = 0;
      },
      changed() {
        this.snapshotRows();
        this.importPending = false;
        this.$emit('changed');
      },
      // --- The lines acts leave (system_3 #12301) ---------------------------
      isLine,
      // A month's count is of rows; a line is not one (review point 2).
      rowCount(group) {
        return group.rows.filter((r) => !r.line).length;
      },
      rowOf(prefix, id) {
        return this.rows.find((r) => r.key === `${prefix}${id}`) || null;
      },
      // Each removed row leaves its own line, a bulk Remove one per row
      // (ruling 1). Focus goes to the first (review point 1).
      onRowsRemoved(rows) {
        const gone = rows.filter(Boolean);
        if (!gone.length) return;
        this.$emit('saved', {
          removedPayments: gone.filter((r) => r.key.startsWith('p')).map((r) => r.id),
          removedExpenses: gone.filter((r) => r.key.startsWith('e')).map((r) => r.id),
        });
        const keys = new Set(gone.map((r) => r.key));
        const made = gone.map((r) => lineRow(r, { kind: 'removed', text: removedText(r), amount: this.signedAmount(r), restorable: true }));
        this.lines = [...this.lines.filter((l) => !keys.has(l.rowKey)), ...made];
        this.focusLine(made[0].key);
      },
      // A saved row: where it went is known once the refetch lands
      // (placeSavedLine, from the `rows` watcher).
      onRowEdited(row) {
        this.editedFrom = row ? { ...row } : null;
      },
      // An edit dialog saved: its line as before, and the stored row to the
      // page (#12316 ruling 3).
      onDialogEdited(prefix, was, saved) {
        this.onRowEdited(this.rowOf(prefix, was.id));
        this.emitSaved(prefix === 'p' ? 'payments' : 'expenses', saved);
      },
      // Only a row the server answered with: an answer without one leaves
      // the page to the refresh.
      emitSaved(list, rows) {
        const stored = (Array.isArray(rows) ? rows : [rows]).filter((r) => r && r.id != null);
        if (stored.length) this.$emit('saved', { [list]: stored });
      },
      // Ruling 5: no line while the row stays where it is. Its old place says
      // where it went: hidden by a filter, or under another month. The
      // refetch comes in two parts (payments, then expenses), so this waits
      // until the edited row itself has changed.
      placeSavedLine(rows) {
        const was = this.editedFrom;
        if (!was) return;
        const now = rows.find((r) => r.key === was.key);
        if (!now) return;
        if (JSON.stringify(now.payment || now.expense) === JSON.stringify(was.payment || was.expense)) return;
        this.editedFrom = null;
        let text = '';
        if (!this.shown.some((r) => r.key === now.key)) text = SAVED_HIDDEN;
        else if (monthKey(now.paid_on) !== monthKey(was.paid_on)) text = savedMovedText(now.paid_on);
        if (!text) return;
        const line = lineRow(was, { kind: 'saved', text, restorable: false });
        this.lines = [...this.lines.filter((l) => l.key !== line.key), line];
        this.focusLine(line.key);
      },
      // A "Saved. …" line goes on the next change of a filter (review point 3).
      dropSavedLines() {
        if (this.lines.some((l) => l.line.kind === 'saved')) this.lines = this.lines.filter((l) => l.line.kind !== 'saved');
      },
      // After each fresh read of the removed rows (review point 4). A
      // removed line is settled once its row is seen removed; a settled line
      // whose row is no longer removed (restored or deleted for good from the
      // removed view, or elsewhere) goes. A refused Restore says instead what
      // is true. A line not yet seen removed is left alone: the read may
      // predate the act.
      settleLines() {
        const removed = new Set([...this.removedPayments.map((p) => `p${p.id}`), ...this.removedExpenses.map((e) => `e${e.id}`)]);
        const live = new Set(this.rows.map((r) => r.key));
        const next = [];
        for (const l of this.lines) {
          const line = l.line;
          if (line.kind !== 'removed' || line.restoring) {
            next.push(l);
            continue;
          }
          const isRemoved = removed.has(l.rowKey);
          if (line.refused) {
            if (isRemoved) next.push({ ...l, line: { ...line, refused: false } });
            else next.push({ ...l, line: { kind: 'note', text: live.has(l.rowKey) ? ALREADY_RESTORED : DELETED_FOR_GOOD, restorable: false } });
          } else if (isRemoved) {
            next.push(line.settled ? l : { ...l, line: { ...line, settled: true } });
          } else if (!line.settled) {
            next.push(l);
          }
        }
        this.lines = next;
      },
      // Ruling 2: "Restore" on the line puts the row back in its place. The
      // line holds focus until the row is back, then the row's door takes it
      // (restoredBack), so focus never falls to the page body.
      async restoreLine(row) {
        if (this.restoringLine) return;
        this.restoringLine = row.key;
        const focusHere = this.$el.querySelector(`[data-line-key="${row.key}"]`);
        if (focusHere) focusHere.focus();
        let ok = false;
        try {
          await rowAction(row.direction === 'in' ? 'payments' : 'expenses', 'restore', [row.id]);
          ok = true;
        } catch {
          // Refused: the fresh read says why (settleLines).
        } finally {
          this.lines = this.lines.map((l) => (l.key === row.key ? { ...l, line: { ...l.line, ...(ok ? { restoring: true } : { refused: true }) } } : l));
          this.restoringLine = '';
          this.changed();
        }
      },
      // A restored row is back in the list: its line goes and the row's door
      // takes focus.
      restoredBack(rows) {
        const live = new Set(rows.map((r) => r.key));
        const back = this.lines.filter((l) => l.line.restoring && live.has(l.rowKey));
        if (!back.length) return;
        this.lines = this.lines.filter((l) => !back.includes(l));
        const key = back[0].rowKey;
        this.$nextTick(() => {
          const row = this.$el.querySelector(`[data-row-key="${key}"]`);
          const door = row && row.querySelector('[data-test="payment-edit"], [data-test="expense-edit"], [data-test="card-body"]');
          if (door) door.focus();
        });
      },
      // The line takes focus once drawn, also after a dialog has handed focus
      // back to the button that opened it, which the line has replaced.
      focusLine(key) {
        const go = () => {
          const el = this.$el && this.$el.querySelector(`[data-line-key="${key}"]`);
          if (el && document.activeElement !== el) el.focus();
        };
        this.$nextTick(() => {
          go();
          setTimeout(go, 0);
        });
      },
      // An import's reload also names the months its rows went to. A second
      // step of the same import (the PayPal expenses) keeps the first step's
      // snapshot, so the line names both.
      importChanged(sameImport = false) {
        if (!(sameImport && this.importPending && this.revealFrom)) {
          this.snapshotRows();
          this.landedIn = '';
        }
        this.importPending = true;
        this.$emit('changed');
      },
      // The lines about the list go when ze changes what it shows or what is
      // selected (system_3 #12298 ruling 4). Called from zir own ticks and
      // filters only, never from a watcher: a refused bulk action sets the
      // selection and its line together, and must keep the line.
      // `generateError` is a prop the view owns, so the panel asks the view
      // to clear it: a write to a prop throws, and the tick would be lost.
      clearListLines() {
        this.rowError = '';
        this.bulkError = '';
        this.createError = '';
        if (this.generateError) this.$emit('clear-generate-error');
      },
      toggle(key, on) {
        this.clearListLines();
        this.selected = on ? [...new Set([...this.selected, key])] : this.selected.filter((x) => x !== key);
      },
      selectAllShown(on) {
        this.clearListLines();
        const keys = this.selectableShown.map((r) => r.key);
        this.selected = on ? [...new Set([...this.selected, ...keys])] : this.selected.filter((key) => !keys.includes(key));
      },
      // Set one category on every selected row, all of one direction: one
      // PATCH per row, in list order, to the payment or the expense the row
      // is. Rows that succeed leave the selection; rows the server refuses
      // stay selected and are named in one alert that stays until the next
      // bulk action (design_agent c60951 rule 5, D2).
      //
      // A payment on an invoice keeps its category, so it is not sent: it
      // stays ticked and the line counts it. Choosing Paid work, which it
      // already has, leaves nothing undone, so it is neither counted nor
      // kept (system_3 #12317 ruling 3, review point 3).
      async setCategory(category) {
        if (!category || !this.canSetCategory || this.bulkSaving) return;
        const ticked = this.selectableShown.filter((r) => this.selected.includes(r.key));
        const held = ticked.filter((r) => r.direction === 'in' && onInvoice(r.payment));
        const rows = ticked.filter((r) => !held.includes(r));
        const skipped = category === 'paid_work' ? [] : held;
        this.bulkSaving = true;
        this.bulkError = '';
        this.rowRefusal = null;
        const failed = [];
        for (const row of rows) {
          this.saving = new Set([...this.saving, row.key]);
          try {
            if (row.direction === 'out') this.emitSaved('expenses', await patchExpense(row.id, { category }));
            else this.emitSaved('payments', await patchPayment(row.id, { category }));
          } catch (err) {
            const failure = errorOf(err);
            const reason = failure.code === 'payment_on_issued_invoice' ? 'on an issued invoice; cancel it first' : failure.message;
            failed.push({ row, reason });
          } finally {
            const next = new Set(this.saving);
            next.delete(row.key);
            this.saving = next;
          }
        }
        this.selected = [...skipped, ...failed.map((f) => f.row)].map((r) => r.key);
        const lines = [];
        if (skipped.length) lines.push(skippedLine(skipped.length, ticked.length));
        if (failed.length) lines.push(bulkFailureLine(failed, ticked.length));
        this.bulkError = lines.join(' ');
        this.bulkSaving = false;
        this.changed();
      },
      // Remove the selection, a mistaken upload taken out in one go (§3.143
      // Decision 4). The first press arms; the second sends one
      // all-or-nothing request per table, payments first. A refused payment
      // request removes nothing, and the expenses are not sent. If the
      // expenses are refused after the payments went, the alert says which
      // part was removed, and the expenses stay selected.
      async removeSelected(event) {
        if (this.selected.length === 0 || this.removing) return;
        if (!this.confirmingRemove) {
          this.confirmingRemove = true;
          this.removeArm.arm(event);
          return;
        }
        if (!this.removeArm.answers(event)) return;
        this.removeArm.disarm();
        const paymentRows = this.selectedPayments;
        const expenseRows = this.selectedExpenses;
        const paymentIds = paymentRows.map((r) => r.id);
        const expenseIds = expenseRows.map((r) => r.id);
        const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
        this.removing = true;
        this.bulkError = '';
        let paymentsRemoved = false;
        try {
          if (paymentIds.length) {
            await removePayments(paymentIds);
            paymentsRemoved = true;
          }
          if (expenseIds.length) await removeExpenses(expenseIds);
          this.selected = [];
          this.onRowsRemoved([...paymentRows, ...expenseRows]);
        } catch (err) {
          // The server's sentence, with no row id in it (#12322 ruling 4).
          const reason = withoutRowIds(errorOf(err).message);
          if (paymentsRemoved) {
            this.onRowsRemoved(paymentRows);
            this.selected = this.selectedExpenses.map((r) => r.key);
            this.bulkError = `${plural(paymentIds.length, 'payment')} removed; ${plural(expenseIds.length, 'expense')} kept: ${reason}`;
          } else {
            this.bulkError = `Nothing was removed: ${reason}`;
          }
        } finally {
          this.removing = false;
          this.confirmingRemove = false;
          this.changed();
        }
      },
      // Create invoice acts only when every selected row is Paid work money
      // in; the server is still the rule (it refuses any other category, and
      // a payment already invoiced).
      async createInvoice() {
        this.creating = true;
        this.createError = '';
        try {
          // In the order ze selected them: the draft's lines follow it.
          const ids = this.selected.filter((key) => key.startsWith('p')).map((key) => Number(key.slice(1)));
          const detail = await createDraft(ids);
          this.selected = [];
          this.$emit('open-invoice', detail.invoice.id);
          this.changed();
        } catch (err) {
          this.createError = errorOf(err).message;
        } finally {
          this.creating = false;
        }
      },
      // The ticked payments, in the order ze ticked them; the view drafts one
      // invoice each and opens the review.
      // Keeps `barHeight` equal to the bar's rendered height while it shows.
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
          const bar = this.$refs.selectionBar;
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
      generateSelected() {
        const ids = this.selected.filter((key) => key.startsWith('p')).map((key) => Number(key.slice(1)));
        if (!ids.length) return;
        this.generatingRow = null;
        this.$emit('generate', ids);
      },
      // A row "Generate invoice" is offered on: money in, marked Paid work,
      // on no invoice. The server stays the rule; a row it would refuse has
      // no button rather than a dead one.
      canGenerateRow(row) {
        const p = row.payment;
        return Boolean(p) && row.direction === 'in' && p.category === 'paid_work' && !p.invoice && !this.isPayPalTransferIntoN26(p) && !this.keptNothing(p);
      },
      // Ruling 10: rows follow the payment and take back all of it. Only
      // once the rows are read; before that the server stays the rule.
      keptNothing(payment) {
        const rows = this.followers.get(payment.id);
        return Boolean(rows) && nothingKept(payment, rows);
      },
      // One row's invoice, straight into the review at 1 / 1. The ticks on
      // other rows are left as they are.
      generateRow(payment) {
        this.generatingRow = payment.id;
        this.$emit('generate', [payment.id]);
      },
      async patch(row, change) {
        this.rowError = '';
        this.rowRefusal = null;
        this.saving = new Set([...this.saving, `p${row.id}`]);
        try {
          this.emitSaved('payments', await patchPayment(row.id, change));
          this.changed();
        } catch (err) {
          // The server refused (a draft made in another tab, an invoice
          // issued there); the parent's reload puts the row back to the
          // truth, and the reason stands under the row (system_3 #12317
          // ruling 4). Any other refusal keeps its own sentence, there too.
          const failure = errorOf(err);
          const text = failure.code === 'payment_on_draft' ? NOT_CHANGED_ON_DRAFT : refusalOf(failure, { form: 'payment' }).text;
          this.rowRefusal = { key: `p${row.id}`, text };
          this.changed();
        } finally {
          const next = new Set(this.saving);
          next.delete(`p${row.id}`);
          this.saving = next;
        }
      },
    },
  };
</script>

<style scoped>
  /* The expenses-unread line and its "Try again" (system_3 #12316). */
  .unread {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
  }

  /* Layout per the #8399 spec (§3.114): on a phone the panel reads actions →
     filters → list, every control full width at the page edge; wide, the
     actions sit right and the filter left on one row. */
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* The head row is the container the ways in measure themselves against
     (design_agent c61923 on system_3 #9942): .ways-in is sized by its own
     buttons, so it cannot be its own container; the full-width head can. */
  .panel-head {
    display: flex;
    justify-content: flex-end;
    margin-bottom: var(--space-md);
    container: ways-in / inline-size;
  }

  /* The ways-in wrapper (#11019-A2). At 640px and up it is a plain div that
     must not exist for layout: .ways-in stays the head row's flex item, as
     the container states below assume. */
  div.ways-in-fold {
    display: contents;
  }

  /* Below 640px it is the "Add or import" disclosure: a full-width
     secondary-button skin on the global .fold-summary, which gives the 44px
     height and the caret that turns when open (§3.41, Design ack c69874
     item 1). */
  details.ways-in-fold {
    width: 100%;
  }

  .ways-in-fold__summary {
    justify-content: center;
    padding: var(--space-xs) var(--space-md);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-elevated);
    color: var(--text-body);
    font-weight: var(--font-weight-medium);
  }

  .ways-in-fold__summary:hover {
    border-color: var(--brand-primary);
    color: var(--brand-primary-hover);
  }

  .ways-in-fold__summary:focus-visible {
    outline: none;
    box-shadow: var(--shadow-focus);
  }

  details[open] > .ways-in-fold__summary {
    margin-bottom: var(--space-xs);
  }

  /* The one-row state never wraps: the container query below guarantees its
     780px, and WebKit's subpixel sum wraps the fourth button at exactly
     780px if wrapping is allowed (measured on system_3 #10627). */
  .ways-in {
    display: flex;
    flex-wrap: nowrap;
    justify-content: flex-end;
    gap: var(--space-sm);
  }

  /* Three states, keyed on the head row's width, never the viewport (design_agent
     c66159 on system_3 #10627, refining c61923 for four buttons; §3.135
     Decisions 1 and 2). One row when the four fit: 202 + 202 + 178 + 162 +
     3 × 12 = 780px = 48.75rem. Below that, a 2×2 of equal columns, the pairs
     by hand then from a file, in DOM order: two columns as wide as the widest
     button plus the gap, 202 + 12 + 202 = 416px = 26rem. Below 26rem all four
     stack full width, as on a phone. In rem, so it moves with zir text size;
     the spec sweeps it and fails on any partial row. */
  @container ways-in (width < 48.75rem) {
    .ways-in {
      display: grid;
      grid-template-columns: 1fr 1fr;
      width: 100%;
    }

    .ways-in .block-on-phone {
      width: 100%;
    }
  }

  @container ways-in (width < 26rem) {
    .ways-in {
      grid-template-columns: 1fr;
      /* The stacked state alone takes an 8px gap, so the first payment card
         stays on a 390×844 phone's first screen with four ways in
         (design_agent c66182 on system_3 #10627). One row and the 2×2 keep
         12px. */
      gap: var(--space-xs);
    }
  }

  .manual-line {
    margin-top: var(--space-2xs);
  }

  .delete-reason {
    margin-top: var(--space-2xs);
    font-size: var(--text-sm);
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

  .upload__input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }

  .nowrap {
    white-space: nowrap;
  }

  .date-order {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    margin-bottom: var(--space-md);
  }

  .date-order p {
    margin: 0;
  }

  .date-order__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }

  .removed-show {
    align-self: flex-start;
    margin-top: var(--space-sm);
  }

  /* The import line's "restore it on Transactions": a link in the dark
     card's own ink (§3.18, §3.121), opening the removed view (D14). */
  .summary__link {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    color: var(--text-on-dark);
    text-decoration: underline;
    cursor: pointer;
  }

  /* AspCard is dark in both themes; set the ink here (§3.18). */
  .summary {
    margin-bottom: var(--space-md);
    color: var(--text-on-dark);
  }

  .summary__line {
    margin: 0;
  }

  .summary__undone {
    margin-top: var(--space-xs);
  }

  .summary__undone-list {
    list-style: none;
    margin: var(--space-xs) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  /* The muted lines after the named rows keep the list's own gap from the
     last row's door, instead of sitting against it. */
  .summary__undone-list + .summary__line {
    margin-top: var(--space-xs);
  }

  /* The line's text, then its door at the right edge, as a row's door sits
     (§3.159 Decision 3). On a phone the door wraps under the text. */
  .summary__undone-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-sm);
  }

  .summary__undone-text {
    flex: 1 1 20rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* The card's one action, on its own line under the sentence. */
  .summary__actions {
    margin: var(--space-sm) 0 0;
  }

  .summary__reasons {
    margin: var(--space-xs) 0 0;
    padding-left: var(--space-lg);
  }

  /* Filter left, actions right. If the actions cannot sit beside the
     filter, they wrap below it as one unit, right-aligned; the two controls
     never split (design_agent c60951, placement). */
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-sm);
    margin-bottom: var(--space-sm);
  }

  /* The direction strip, then the category select (§3.143 Decision 3). */
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }

  .filter {
    width: 16rem;
  }

  /* A long category ("Out · materials and supplies") ends in an ellipsis in
     the trigger; the open panel shows it whole. */
  .filter :deep(.select__trigger) {
    min-width: 0;
  }

  .filter :deep(.select__value) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* AspSelect forwards a class to its trigger, not its root, so a wrapper
     makes it fill the row. */
  .full-select :deep(.select) {
    display: flex;
    width: 100%;
  }

  /* In a table cell the select fills the cell instead of its own 10rem
     minimum, which with the cell padding overflowed every select column by
     ~12px and pushed the last one out of the table's box (#8407). A value too
     long for the cell ends in an ellipsis; its title and the open panel show
     it whole. */
  .cell-select :deep(.select) {
    display: flex;
    width: 100%;
  }

  .cell-select :deep(.select__trigger) {
    min-width: 0;
    padding: 0 var(--space-xs);
    gap: var(--space-2xs);
    /* A wrapped label grows the trigger instead of spilling out of it. */
    height: auto;
    min-height: var(--asp-select-height, 34px);
  }

  /* No category label is cut (system_3 #12275 ruling 3): the column is as
     wide as the longest starter option, and a longer name (the server takes
     100 characters) wraps in the trigger instead of ending in an ellipsis
     (review point 2). */
  .cell-select :deep(.select__value) {
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: left;
  }

  .paid-work-reason {
    display: block;
    margin-top: var(--space-2xs);
    font-size: var(--text-sm);
  }

  .create {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    margin-left: auto;
  }

  /* The invoice buttons' row in the phone's bar; elsewhere it is no box. */
  .bar-invoices {
    display: contents;
  }

  .create__actions {
    display: flex;
    flex-wrap: nowrap;
    align-items: flex-start;
    gap: var(--space-sm);
  }

  /* Wide enough for its longest label on one line (operator c61550: no
     wrapping in these buttons, system_3 #9968): "Set category of selected
     payments" measured 281px at the desktop text size and 314px below 768px,
     where option text is --text-base, and today's "… selected rows" is
     shorter. A fixed width in rem fits both, so picking rows does not shift
     the row and it grows with zir text size. */
  .set-category {
    width: 20rem;
  }

  /* Keyed on the toolbar's width, never the viewport, like the ways in: the
     sidebar at 768 leaves the panel 504px (system_3 #10631). One row while
     the controls fit; below that, Set category takes its own full-width row
     and Remove, Create invoice and Generate sit under it on the right, so the
     row never scrolls sideways and the primary stays rightmost.

     The threshold is the widest ticked state, measured in Chromium at the
     desktop text size (system_3 #11753): Set category 320 + the armed
     "Remove 12 transactions" 210 + "Create invoice from 12 payments" 282 +
     "Generate 12 invoices" 194 + 3 × 12 gaps = 1042px, and about one
     character more for each of the three counts at 100 transactions or
     more: 1072px = 67rem. (It was 63rem while the armed button read
     "Remove 12 rows", 146px; system_3 #12288.) At rest the row is shorter (754px), but it switches at
     the same width: ticking must not move the list, so the row just ticked
     stays under the pointer (§3.157 Decision 2's reason, on the desktop
     toolbar; design ruling c73081). The 44rem before this was derived from
     three controls, before Generate joined the row (#513): a ticked row ran
     138px past a 760px toolbar, and an unticked one past a 704 to 753px
     toolbar. */
  .toolbar {
    container: selection-bar / inline-size;
  }

  /* Two hint lines' height is kept under the buttons whether or not a hint
     shows: the at-rest "Select transactions to…", nothing at one ticked, the pair
     hint from two ticked, and Set category's line above the invoice
     buttons' for a mixed selection. With one line reserved a mixed
     selection moved "Select all" and the list 24px (design ruling c73141 on
     system_3 #11753; two lines, §3.173 Decision 50, #12286). */
  .create__hints {
    /* Each hint's own top margin, twice, and two lines. */
    min-height: calc(2 * var(--space-2xs) + 2lh);
    font-size: var(--text-sm);
  }

  @container selection-bar (width < 67rem) {
    .create {
      width: 100%;
    }

    .create__actions {
      flex-wrap: wrap;
      justify-content: flex-end;
      width: 100%;
    }

    .set-category {
      width: 100%;
    }
  }

  /* Below 640px: the selection's actions as a bar pinned to the bottom of
     the screen (§3.157 Decision 2, system_3 #11371). On the card surface with
     its own ink, a top border, and room for the phone's home indicator. It
     is teleported to <body>, so these rules reach it by its class alone. */
  .selection-bar {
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

  /* AspCard draws a border and rounded corners all round; pinned to the
     screen's bottom the bar has a top edge only. Its own class twice, so
     these win over the card's without !important. */
  .selection-bar.selection-bar {
    border-width: 1px 0 0;
    border-radius: 0;
  }

  /* Two rows of controls (ruling c71227 on system_3 #11019). Row 1: "Set
     category of {n} selected" takes the room, Remove sits beside it at its
     own width. Row 2: the pair in two equal columns, the primary on the
     right, with no lead line (c81392 on system_3 #12286). */
  .selection-bar .create__actions {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-start;
    width: 100%;
    gap: var(--space-xs);
  }

  .selection-bar .set-category {
    flex: 1 1 0;
    width: auto;
    min-width: 0;
  }

  .selection-bar .block-on-phone {
    width: auto;
  }

  .selection-bar .bar-remove {
    flex: 0 0 auto;
  }

  /* Armed, Remove has the row to itself. */
  .selection-bar .bar-remove:first-child {
    flex: 1 1 100%;
  }

  .selection-bar .bar-invoices {
    display: flex;
    flex: 1 1 100%;
    gap: var(--space-xs);
  }

  .selection-bar .bar-pair {
    flex: 1 1 0;
    min-width: 0;
  }


  /* In the phone's bar each hint stays its own row of the bar's column, with
     the bar's gap, and nothing is reserved: the bar shows only while a row
     is ticked. */
  .selection-bar .create__hints {
    display: contents;
  }

  .selection-bar .create__hint,
  .selection-bar__error {
    margin: 0;
    text-align: left;
  }

  /* The invisible checkbox on an issued invoice's row: its box keeps the
     gutter; it is neither seen, focused nor announced. */
  .select-gutter {
    visibility: hidden;
  }

  .select-all {
    margin-bottom: var(--space-sm);
  }

  /* The rule for the rows whose category is text (system_3 #12317 ruling 2). */
  .category-rule {
    margin: 0 0 var(--space-xs);
  }

  /* A refused category change, under its cell (system_3 #12317 ruling 4). */
  .row-refusal {
    margin: var(--space-2xs) 0 0;
    font-size: var(--text-sm);
  }

  .select-all__note {
    margin: var(--space-2xs) 0 0;
  }

  /* In the table's Invoice cell the state sits on its own line, above the
     Generate invoice button where there is one (system_3 #11020). */
  .invoice-state {
    display: block;
  }

  /* §3.145: one fold per month. The layout is fixed and every column has a
     width, so the columns line up from one month's table to the next. */
  .ledger-group__summary {
    font-weight: 600;
  }

  .ledger-group > :deep(*:not(summary)) {
    margin-top: var(--space-xs);
  }

  /* The table's caption repeats the fold head right above it, so it is
     kept for a screen reader and not drawn (system_3 #12277 ruling 1). The
     design system draws any caption it is passed and has no hidden form, so
     the app hides it here (an app-layer override, as §3.114 makes for
     AspSegmented). */
  .ledger-group :deep(.data-table__caption) {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .ledger-group :deep(table) {
    table-layout: fixed;
    width: 100%;
  }

  .summary__where {
    margin: var(--space-xs) 0 0;
  }

  .create__hint {
    margin: var(--space-2xs) 0 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
    text-align: right;
  }

  /* Payer-written text may break anywhere, so a long PayPal email narrows its
     column instead of pushing the table past its box (#8407). */
  .sender {
    display: block;
    overflow-wrap: anywhere;
  }

  .muted {
    display: block;
    color: var(--text-muted);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .note {
    white-space: pre-line;
    overflow-wrap: anywhere;
  }

  /* The Book's "{who} · {what}" (BookPanel's .description): one run of
     text that wraps, the purpose muted after the payer. */
  .who-what {
    display: block;
    overflow-wrap: anywhere;
  }

  .who-what__what {
    color: var(--text-muted);
  }

  /* As a dot-join the muted line is a block, so this gap now applies, as it
     does to the follow-lines below it (system_3 #14324). */
  .row-detail {
    margin-top: var(--space-2xs);
  }

  /* A part of the line holds one or two facts and lays out no box, so each
     fact is a fact of the dot-join line (style.css .dot-join__line > *). */
  .row-detail__facts {
    display: contents;
  }

  .row-detail__facts > * {
    min-width: 0;
    padding-left: 3ch;
    overflow-wrap: anywhere;
  }

  /* Ruling 7's lines on a payment (system_3 #12350): each its own line. */
  .follow-line {
    display: block;
    overflow-wrap: anywhere;
  }

  .note--cell {
    display: block;
    margin-top: var(--space-2xs);
  }

  /* The client under who and what, on its own line (system_3 #11506). */
  .client-line {
    display: block;
    margin-top: var(--space-2xs);
    font-size: var(--text-sm);
  }

  /* The card's one button sits at the card's start, under its text. */
  .card-generate {
    align-self: flex-start;
    margin-top: var(--space-xs);
  }

  /* "Not invoiced" left, centred on the button's height, and the button
     right, on one line with the button's own space above it (system_3
     #11020, design ruling c73497 item 1). */
  .card-generate-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    margin-top: var(--space-xs);
  }

  /* The card's one action is a standalone touch control on a phone, so it
     takes the 44px house target in height; its label and padding stay sm
     (system_3 #12287, review point 6; §3.99 Tier 2). */
  .card-generate-row .card-generate {
    margin-top: 0;
    min-height: 44px;
  }

  /* An expense card's Receipt, at the card's start as on the Book's card. */
  .card-receipt {
    align-self: flex-start;
  }

  .error {
    margin: 0 0 var(--space-sm);
  }

  .payment-cards {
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

  .payment-card {
    border: 1px solid var(--border-subtle, currentColor);
    border-radius: var(--radius-lg);
    padding: var(--space-sm) var(--space-md);
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  /* A payment card's body opens its edit dialog (§3.143 Decision 5). */
  .payment-card--tap {
    cursor: pointer;
  }

  /* The card's body button (system_3 #11661) has no box of its own: the card
     keeps its look, and every line sits where it did. Its column repeats
     the card's, so the text keeps its spacing. */
  .payment-card {
    position: relative;
  }

  .card-body {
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

  /* The focus ring is drawn on the card's box, not around the text. */
  .card-body:focus-visible {
    outline: none;
  }

  .payment-card:has(> .card-body:focus-visible) {
    box-shadow: var(--shadow-focus);
    border-color: var(--text-body);
  }

  /* The checkbox, outside the button, over its spot in the top line, with
     a 44x44 hit area centred on the 16px box (system_3 #12287 ruling 8, as
     the Invoices card's): the label is the area, so a tap anywhere in it
     ticks and never opens the card. The area starts 14px left of the box
     and 10px above the top line (44 = 16 + 2 x 14; 44 = 24 + 2 x 10). */
  .card-check {
    position: absolute;
    top: calc(var(--space-sm) - 10px);
    left: calc(var(--space-md) - 14px);
    height: 44px;
    display: flex;
    align-items: center;
    z-index: 1;
  }

  .card-check :deep(.checkbox) {
    width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  /* The room before the name is 24px, not the box's 16, so the 44px area
     ends before the name begins: a tap on the name opens the card. */
  .card-check-space {
    visibility: hidden;
    display: inline-block;
    flex: none;
    width: 24px;
    height: 16px;
  }

  .payment-card__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .payment-card__who {
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
    min-width: 0;
  }

  .amount {
    font-variant-numeric: tabular-nums;
  }

  /* §3.140 Decision 2: money in in body ink, money out in the error text red
     with a minus sign, the bookkeeping convention, not an alarm. */
  .in-amount {
    color: var(--text-body);
  }

  .out-amount {
    color: var(--feedback-error-text);
  }

  .invoice-line {
    margin-top: var(--space-2xs);
  }

  /* The invoice's name as a link (system_3 #11568): today's words, ink and
     size, underlined. Its button is at least 24px tall (§3.122 P8): the link
     variant has no box, and on a card a tap just beside the word would
     otherwise land on the card. */
  /* Doubled class: AspButton's own .btn--link sets min-block-size: 0 with
     the same specificity and would otherwise win. */
  .invoice-link.invoice-link {
    display: inline-flex;
    align-items: center;
    min-block-size: 24px;
  }

  /* The phone card's "{category} · {client} · {state}" (#11019-A4): facts
     joined by the global .dot-join, so it wraps between whole phrases and no
     line starts or ends with a dot (system_3 #12287 ruling 10). */
  .category-line {
    overflow-wrap: anywhere;
  }

  /* "Uncategorised" decides "does it still need an invoice?", so it takes
     the card's ink while the rest of the line stays muted (c69874 item 5).
     The card paints no background and inherits the page's ink (§3.18), so
     "card ink" is the body ink its amount already uses, in both themes. */
  .category-line__open {
    color: var(--text-body);
  }

  /* "Not invoiced" is the open item: the muted line's size, in body ink, like an open category
     (system_3 #11020, design ack c73490 item 1). */
  .invoice-state--open {
    color: var(--text-body);
  }

  @media (max-width: 640px) {
    .panel-head,
    .toolbar,
    .ways-in {
      flex-direction: column;
      align-items: stretch;
    }

    /* 4px, not 16px, under "Add or import": one of the four gaps above the
       list that §3.157's budget trims on a phone (design_agent c71509 on
       system_3 #11019, built as #11576; 12px to 4px by c73520 on #11020). */
    .panel-head {
      margin-bottom: var(--space-2xs);
    }

    .filter,
    .create,
    .set-category {
      width: 100%;
    }

    /* On a phone the direction strip and the category select share one row,
       so the first card stays on a 390×844 first screen (design_agent c66182
       on system_3 #10627). */
    .filters {
      flex-wrap: wrap;
    }

    .filters .filter {
      flex: 1 1 0;
      width: auto;
      min-width: 0;
    }

    /* The Invoice filter takes a line of its own under them (system_3
       #11020); a basis of 0 above keeps the category select beside the
       strip at rest. A set category too long for that room takes a line of
       its own too (system_3 #12293), and on it a name longer than the line
       wraps, growing the trigger, instead of ending in an ellipsis: the
       server takes 100 characters. */
    .filters .filter--invoice,
    .filters .filter--own-line {
      flex-basis: 100%;
    }

    .filter--own-line :deep(.select__trigger) {
      height: auto;
      min-height: var(--asp-select-height, 34px);
      padding-top: var(--space-2xs);
      padding-bottom: var(--space-2xs);
    }

    .filter--own-line :deep(.select__value) {
      white-space: normal;
      overflow-wrap: anywhere;
      text-align: left;
    }

    /* The Invoice filter's line sits 4px under the strip and category, the
       phone toolbar's own gap (c68157 on #10636), not the 12px above 640
       (system_3 #11020, design ruling c73497 item 2). */
    .filters {
      row-gap: var(--space-2xs);
    }

    .create {
      align-items: stretch;
      margin-left: 0;
    }

    .create__actions {
      flex-direction: column;
      align-items: stretch;
    }

    .create__hint {
      text-align: left;
    }

    .block-on-phone,
    .date-order__actions :deep(button) {
      width: 100%;
    }

    .date-order__actions {
      flex-direction: column;
    }

    /* On a phone the three gaps between the filters and the list are 4px, so
       the first month line ends on the first screen at 390×844 and is never
       cut through its text (design_agent c68157 on system_3 #10636, the note
       under §3.145 Decision 4). Above 640px they stay 12px. */
    .toolbar {
      gap: var(--space-2xs);
      margin-bottom: var(--space-2xs);
    }

    .select-all {
      margin-bottom: var(--space-2xs);
    }
  }
</style>
