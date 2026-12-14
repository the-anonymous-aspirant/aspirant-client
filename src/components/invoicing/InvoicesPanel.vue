<template>
  <section class="invoices-panel" data-test="invoices-panel">
    <h2 class="visually-hidden">Invoices</h2>

    <!-- What the last generation or review did, above the toolbar (§3.159
         Decision 1: ways in, status, toolbar). -->
    <p v-if="generateError" class="error refusal" role="alert" data-test="generate-error">{{ generateError }}</p>
    <p v-else-if="reviewSummary" class="status-line" role="status" data-test="review-summary">{{ reviewSummary }}</p>

    <!-- §3.159 Decision 5: the period comes first in the filters, and what it
         governs, "Generate invoices for {month}", sits on the toolbar's right
         (system_3 #11505, operator c70806 on #10985). -->
    <!-- Two rows, in keyboard order. First the month and what it governs:
         the picker on the left, Generate on the right (stacked on a phone, so
         Generate stays on the first screen). Then the other filters, in the
         row they had before, so its wrapping rule (#9968) is untouched
         (design ack c70970). -->
    <div class="toolbar">
    <div class="period">
    <!-- "Work done in", not "Month": the two date fields below filter by
         issue date, and this one does not. -->
    <div class="filter-field filter-field--month full-select">
      <span class="filter-field__caption" aria-hidden="true">Work done in</span>
      <AspSelect :model-value="month" :options="monthOptions" aria-label="Work done in" data-test="filter-month" @update:model-value="pickMonth" />
    </div>
    <!-- The tab's one primary, always in this place (§3.159 Decision 1), so
         ze learns where it lives. Its line says what the press will do before
         the press, and when it cannot act, why. -->
    <div class="generate">
      <AspButton
        :disabled="!month || generateCount === 0"
        :loading="generating"
        aria-describedby="generate-scope"
        data-test="generate-invoices"
        @click="$emit('generate', month)"
      >
        {{ generateLabel }}
      </AspButton>
      <p id="generate-scope" class="generate__scope muted" data-test="generate-scope">{{ generateScope }}</p>
    </div>
    </div>
    <!-- Every control carries a visible caption so they line up; the
         aria-labels stay the accessible names. -->
    <div class="filters" role="group" aria-label="Filter invoices">
      <div class="filter-field filter-field--search">
        <span class="filter-field__caption" aria-hidden="true">Client</span>
        <AspInput v-model="search" type="search" placeholder="Search client" aria-label="Search by client name" data-test="filter-search" />
      </div>
      <!-- Below 640px the filters set once go behind one door (system_3
           #12279 ruling 1, §3.122 P6), so the list reaches the first screen;
           the month and the client search stay out. Its summary counts what
           is set, and while it is closed a line names them. At 640px and up
           it is a plain wrapper with display: contents, so the row and its
           wrapping rule (#9968) are as before. -->
      <component
        :is="narrow ? 'details' : 'div'"
        class="more-filters"
        :open="narrow ? moreOpen : undefined"
        data-test="more-filters"
        @toggle="onMoreToggle"
      >
      <summary v-if="narrow" class="fold-summary more-filters__summary" data-test="more-filters-summary">{{ moreFiltersLabel }}</summary>
      <div class="filter-field filter-field--status full-select">
        <span class="filter-field__caption" aria-hidden="true">Status</span>
        <AspSelect v-model="status" :options="statusOptions" aria-label="Status" data-test="filter-status" />
      </div>
      <!-- The two dates wrap as one unit, so a date is never alone on a row
           (design_agent on #9968, §3.53 applied to a toolbar). -->
      <div class="filter-dates">
        <AspDateInput type="date"
          v-model="issuedFrom"
          label="Issued from"
          clearable
          empty-text="No limit"
          data-test="filter-from"
        />
        <AspDateInput type="date"
          v-model="issuedTo"
          label="Issued until"
          clearable
          empty-text="No limit"
          data-test="filter-to"
        />
      </div>
      </component>
      <p v-if="narrow && !moreOpen && moreFiltersSet.length" class="more-filters__set muted" data-test="more-filters-set">{{ moreFiltersSet.join(' · ') }}</p>
    </div>
    </div>

    <!-- Drafts the chosen month leaves out are never hidden without a word
         (system_3 #12278 ruling 3): one line under the toolbar, above the
         list where they would be. A draft with no work date has no month, so
         it is counted here. Not drawn when the count could not be read, nor
         while a search or filter's empty state answers (design ruling c80875):
         that state gives its own count and way out. -->
    <p v-if="draftsElsewhere && !filterEmptyShown" class="elsewhere" data-test="drafts-elsewhere">
      {{ draftsElsewhereLine }}
      <AspButton variant="link" data-test="show-all-months" @click="showAllMonths">Show all months</AspButton>
    </p>

    <!-- A failed read is said as failed, with "Try again" (system_3 #12316
         rulings 2 and 6). After a list has arrived, a failed refresh keeps it
         under this line rather than taking it away. -->
    <div v-if="loadError" class="unread">
      <p class="error refusal" role="alert" data-test="invoices-error">{{ loadError }}</p>
      <AspButton variant="secondary" size="sm" data-test="invoices-retry" @click="retryLoad">Try again</AspButton>
    </div>
    <!-- Loading is said as loading, never as "No invoices yet" (#12316
         ruling 6): nothing below is drawn until the list has arrived. -->
    <p v-if="!listArrived" v-show="!loadError" class="muted" role="status" data-test="invoices-loading">Loading invoices…</p>
    <!-- Until the opening month is chosen (once the invoices are read), the
         list is not drawn, so it never shows one month and then another. -->
    <div v-else-if="!monthReady" data-test="invoices-settling" />
    <AspEmptyState
      v-else-if="monthRows.length === 0 && !filtered"
      heading="No invoices yet"
      message="Mark payments as Paid work on the Transactions tab, then generate their invoices from either tab."
      data-test="invoices-empty"
    />
    <!-- A month with nothing in it yet is the usual state before the first
         generation, so it names the month, not "these filters", and says
         which month it is: the work month (#12278 ruling 2). -->
    <AspEmptyState
      v-else-if="monthRows.length === 0 && onlyMonthFilter"
      :heading="`No invoices for work done in ${monthName} yet.`"
      :message="generateCount ? `“${generateLabel}” makes one draft for each paid-work payment of the month. You review each one before it is issued.` : ''"
      data-test="invoices-month-empty"
    />
    <!-- A search or filter with nothing in the chosen month says what the
         other months hold, and the way to them (#12278 ruling 4). The
         server's rows are every month's; the month is filtered here. -->
    <!-- Its way out is the same link button as ruling 3's line, never a
         second primary: Generate is the tab's one (§3.159 Decision 1). -->
    <AspEmptyState
      v-else-if="monthRows.length === 0 && month && rows.length"
      variant="filtered"
      :heading="elsewhereHeading"
      data-test="invoices-filtered-elsewhere"
    >
      <template #action>
        <AspButton variant="link" data-test="show-all-months" @click="showAllMonths">Show all months</AspButton>
      </template>
    </AspEmptyState>
    <AspEmptyState
      v-else-if="monthRows.length === 0"
      variant="filtered"
      :heading="searchText ? `No invoices match '${searchText}'.` : 'No invoices match these filters.'"
      data-test="invoices-filtered-empty"
    />
    <!-- Six columns do not fit a phone (§3.114 decision 6): below 640px each
         invoice is a card button that opens it, like a row click. An issued
         card has its checkbox beside the button, not inside it (a checkbox in
         a button is invalid and the two clicks would collide); other cards keep
         a blank gutter of the same width, so the numbers line up. -->
    <!-- §3.145: the list folds into a Drafts group and one group per issue
         month, newest first. The one "select all" sits above the groups on both
         layouts, and counts issued rows in open groups only (Decision 5). -->
    <template v-else>
    <div v-if="shownIssued.length" class="select-all" data-test="select-all-shown">
      <AspCheckbox
        :model-value="allShownSelected"
        :indeterminate="someShownSelected"
        :label="`Select all ${shownIssued.length} issued shown`"
        :disabled="mergeDownloading"
        @update:model-value="selectAllShown"
      />
      <!-- A selection says so where ze ticks (system_3 #12279 ruling 3). The
           file stays in Export (§3.159 Decision 2); the link takes ze there.
           The count and its link wrap as one unit. -->
      <p v-if="selected.length" class="selected-line" data-test="selected-line">
        <span data-test="selected-count">{{ selected.length }} selected for one PDF</span>
        <AspButton variant="link" data-test="go-to-export" @click="goToExport">Go to Export</AspButton>
      </p>
    </div>
    <!-- Says what the tick governs, where the ticking happens, rather than a
         statement about the list above it that the first rows contradict
         (UX walk AM4, system_3 #11021): only issued rows can be ticked for
         "Invoice list (single PDF)" below (#9960, design ack c61576). Shows
         only when one of the other kinds is on screen. -->
    <p v-if="!loadError && hasUnselectable" class="caption" data-test="merge-left-out">
      Only issued invoices can be selected for the PDF: a draft has no PDF yet, and a cancelled invoice is left out.
    </p>
    <details
      v-for="group in groups"
      :key="group.key"
      class="invoice-group"
      :open="openKeys.has(group.key)"
      data-test="invoice-group"
      :data-group="group.key"
      @toggle="onToggle(group.key, $event)"
    >
    <summary class="fold-summary invoice-group__summary" data-test="invoice-group-summary">{{ summaryOf(group) }}</summary>
    <ul v-if="narrow" class="invoice-cards" :aria-label="`Invoices: ${group.label}`">
      <template v-for="row in group.rows" :key="row.id">
      <!-- A deleted draft's line where it stood (system_3 #12301 ruling 4). -->
      <li v-if="row.line" class="invoice-cards__item invoice-cards__item--line" data-test="invoice-line" :data-invoice-id="row.rowId">
        <!-- The same 44px gutter as every card, so the line starts on the
             cards' edge, and a card of the list itself (ruling 8). -->
        <span class="invoice-card__select" aria-hidden="true" />
        <RowLine :text="row.line.text" :line-key="row.id" />
      </li>
      <li v-else class="invoice-cards__item">
        <span class="invoice-card__select">
          <AspCheckbox
            v-if="row.status === 'issued'"
            :model-value="selected.includes(row.id)"
            :aria-label="`Select invoice ${row.invoice_number}`"
            :disabled="mergeDownloading"
            data-test="invoice-select"
            @update:model-value="toggle(row.id, $event)"
          />
        </span>
        <button
          type="button"
          class="invoice-card"
          data-test="invoice-row"
          :data-status="row.status"
          :data-invoice-id="row.id"
          @click="$emit('open', row.id)"
        >
          <!-- The card says at rest that it opens (system_3 #11022, UX walk AM5;
               design ack c72063): the tab's own door word, muted, at the end
               of a line the card already has, so no card grows. It is part of
               the card's one tap, not a second door (§3.159 Decision 3); a
               screen reader and a keyboard are #11661's. -->
          <span v-if="row.invoice_number" class="invoice-card__row">
            <strong class="invoice-identity">{{ row.invoice_number }}</strong>
            <span class="invoice-card__end">
              <AspBadge :status="statusTone(row.status)" :tip="statusTip(row.status)">{{ statusLabel(row.status) }}</AspBadge>
              <span class="muted card-door" aria-hidden="true" data-test="card-door">Open</span>
            </span>
          </span>
          <span v-if="row.invoice_number" class="invoice-card__client">{{ row.client_name || '—' }}</span>
          <!-- A draft has no number, so its client leads, alone on the card's
               full width, and the badge with the door word takes the next
               line: a long name never shares its line with them (system_3
               #12280, §3.173 Decision 33). -->
          <template v-else>
            <!-- A namesake's draft carries its label, the fact starting the
                 next line when the whole does not fit (system_3 #13001). -->
            <strong class="invoice-identity" data-test="draft-card-client"><template v-if="row.client_fact"><span>{{ row.client_plain }}</span>{{ ' ' }}<span class="client-fact" data-test="client-fact">({{ row.client_fact }})</span></template><template v-else>{{ identityOf(row) }}</template></strong>
            <span class="invoice-card__row">
              <AspBadge :status="statusTone(row.status)" :tip="statusTip(row.status)">{{ statusLabel(row.status) }}</AspBadge>
              <span class="muted card-door" aria-hidden="true" data-test="card-door">Open</span>
            </span>
          </template>
          <span class="invoice-card__row">
            <!-- Two facts joined by a dot that never ends a line (system_3
                 #12287 ruling 10): "Work done 2026-07-15 · Issued 2026-11-24",
                 or the two on two lines with no dot between. -->
            <span class="invoice-card__dates muted dot-join"><span class="dot-join__line"><span>Work done {{ serviceLabel(row) }}</span><span v-if="row.issue_date"><span class="dot-join__sep"> · </span>Issued {{ writtenDay(row.issue_date) }}</span></span></span>
            <span class="amount nowrap" :class="{ 'total--cancelled': row.status === 'cancelled' }" data-test="invoice-total">{{ formatMoney(row.total_cents, row.currency) }}</span>
          </span>
        </button>
      </li>
      </template>
    </ul>
    <AspDataTable
      v-else
      :columns="columns"
      :rows="group.rows"
      row-key="id"
      density="compact"
      :caption="`Invoices: ${group.label}`"
      interactive
      :full-row="isLine"
      :row-attrs="(row) => (row.line ? { 'data-test': 'invoice-line', 'data-invoice-id': row.rowId } : { 'data-test': 'invoice-row', 'data-status': row.status, 'data-invoice-id': row.id })"
      @row-click="(row) => $emit('open', row.id)"
    >
      <template #full-row="{ row }">
        <RowLine :text="row.line.text" :line-key="row.id" />
      </template>
      <!-- The checkbox swallows its own click and key, so a tick never opens
           the invoice; the rest of the row still does. -->
      <template #cell-select="{ row }">
        <span v-if="row.status === 'issued'" class="select-cell" @click.stop @keydown.stop>
          <AspCheckbox
            :model-value="selected.includes(row.id)"
            :aria-label="`Select invoice ${row.invoice_number}`"
            :disabled="mergeDownloading"
            data-test="invoice-select"
            @update:model-value="toggle(row.id, $event)"
          />
        </span>
        <!-- A row with no tick keeps the tick's height, so every row is one
             height (system_3 #12280, §3.167's empty gutter). -->
        <span v-else class="select-cell select-cell--empty" aria-hidden="true" data-test="select-gutter"></span>
      </template>
      <!-- A draft has no number yet: "—", and "Draft" is its status badge
           only; the client is in the Client column, once (§3.173 Decision
           33, system_3 #12280). This amends #11021, which named a draft by
           its client here; identityOf still names it for the door. -->
      <template #cell-invoice_number="{ row }">
        <span v-if="row.invoice_number" class="invoice-identity nowrap">{{ row.invoice_number }}</span>
        <span v-else class="muted" data-test="draft-number">—</span>
      </template>
      <!-- A draft's client with its label: the name, then the fact, which
           starts the next line when the label does not fit, and wraps inside
           itself only when it alone is wider than the cell (system_3 #13001
           rulings 1, 2). An issued or cancelled row keeps its name as issued. -->
      <template #cell-client_name="{ row }"><span v-if="row.client_fact" class="client-label"><span>{{ row.client_plain }}</span>{{ ' ' }}<span class="client-fact" data-test="client-fact">({{ row.client_fact }})</span></span><template v-else-if="row.client_name">{{ row.client_name }}</template></template>
      <template #cell-status="{ row }">
        <AspBadge :status="statusTone(row.status)" :tip="statusTip(row.status)">{{ statusLabel(row.status) }}</AspBadge>
      </template>
      <template #cell-service="{ row }"><span class="nowrap">{{ serviceLabel(row) }}</span></template>
      <template #cell-issue_date="{ row }"><span class="nowrap">{{ writtenDay(row.issue_date) || '—' }}</span></template>
      <template #cell-total_cents="{ row }"><span class="nowrap" :class="{ 'total--cancelled': row.status === 'cancelled' }" data-test="invoice-total">{{ formatMoney(row.total_cents, row.currency) }}</span></template>
      <!-- The row's door, in the last column on every tab (§3.159 Decision
           3, system_3 #11501). "Open", not "Edit": an issued invoice opens
           read-only. The whole row still opens it too, so the button stops
           its own click and key, as the checkbox does, and the row opens
           once. -->
      <template #cell-actions="{ row }">
        <span class="row-actions" @click.stop @keydown.stop>
          <AspButton variant="secondary" size="sm" :aria-label="doorName(row)" data-test="invoice-open" @click="$emit('open', row.id)">Open</AspButton>
        </span>
      </template>
    </AspDataTable>
    </details>
    </template>

    <InvoicesChart :refresh-key="refreshKey" />

    <!-- Occasional actions, so they follow the list instead of pushing it
         off the first screen. -->
    <section class="export-group" aria-labelledby="export-heading">
      <h3 id="export-heading">Export</h3>
      <!-- Each file says what it holds and how many, before the click
           (operator c61373: "I seem to only get one item?"). The counts mirror
           the server's own predicates and ignore the list filters above,
           because the files do too (system_3 #9948). -->
      <div class="exports">
        <div class="export">
          <AspButton variant="secondary" class="export__button" data-test="export-all-csv" aria-describedby="export-csv-scope" :disabled="csvCount === 0" @click="startExport('csv')">Invoice list (CSV)</AspButton>
          <p id="export-csv-scope" class="export__scope muted" data-test="export-csv-scope">{{ csvScope }}</p>
        </div>
        <div class="export">
          <AspButton variant="secondary" class="export__button" data-test="export-zip" aria-describedby="export-zip-scope" :disabled="zipCount === 0" @click="startExport('zip')">Invoice list (PDF)</AspButton>
          <p id="export-zip-scope" class="export__scope muted" data-test="export-zip-scope">{{ zipScope }}</p>
        </div>
        <!-- The ticked issued invoices as one PDF, in number order (#9960,
             design ack c61576: the operator's own name for it, c61550 on
             #9656). Button and caption are one unit, as #9948's are. -->
        <div class="export">
          <!-- The file's format and size, above this button only (system_3
               #13293, design ack c83384 1); the CSV and the ZIP keep theirs.
               It takes a line of its own, so the button below it stays on the
               line of the other two (system_3 #13899). -->
          <ExportFormat v-model="mergeChoice" surface="invoices" test="merged-format" class="export__format" />
          <AspButton
            variant="secondary"
            class="export__button"
            :disabled="selected.length === 0"
            :loading="mergeDownloading"
            aria-describedby="export-merged-scope"
            data-test="download-merged"
            @click="startMerge"
          >
            {{ mergeButtonLabel }}
          </AspButton>
          <p id="export-merged-scope" class="export__scope muted" data-test="export-merged-scope">{{ mergeScope }}</p>
        </div>
      </div>
      <p v-if="mergeError" class="error refusal" role="alert" data-test="merge-error">{{ mergeError }}</p>
    </section>

    <ValidationScreen
      v-model:open="exportOpen"
      :url="exportTarget.url"
      :filename="exportTarget.filename"
      :as="exportTarget.as || null"
      @downloading="onDownloading"
      @download-failed="onDownloadFailed"
    />
  </section>
</template>

<script>
  import { AspBadge, AspButton, AspCheckbox, AspDataTable, AspDateInput, AspEmptyState, AspInput, AspSelect } from '@aspirant/design-system';
  import ValidationScreen from './ValidationScreen.vue';
  import ExportFormat from './ExportFormat.vue';
  import { formatLabel, rememberedChoice, wireOf, withTail } from './exportFormat.js';
  import InvoicesChart from './InvoicesChart.vue';
  import RowLine from './RowLine.vue';
  import { draftDeletedText, isLine } from './rowLines.js';
  import { clientFacts } from './clientLabels.js';
  import {
    STATUS_LABELS,
    STATUS_TIPS,
    allInvoicesCsvUrl,
    invoicesZipUrl,
    invoicesMergedPdfUrl,
    errorOf,
    writtenDay,
    formatMoney,
    listInvoices,
  } from './api.js';
  import { latestRead } from './latestRead.js';
  import { monthLeftOutLine, nothingKept, rowsByPayment } from './refundRows.js';
  import { DRAFTS_GROUP, candidateMonths, groupInvoicesByMonth, invoiceCandidates, monthLabel, monthOf, openingMonth, workMonth } from './listGroups.js';

  // Every export goes through the validation screen first (spec §5).
  const EXPORTS = {
    csv: { url: allInvoicesCsvUrl(), filename: 'Rechnungen.csv' },
    zip: { url: invoicesZipUrl(), filename: 'Rechnungen.zip' },
  };

  // The review list (spec §4.7): every invoice with number, status, client,
  // service date, issue date and total; filtered by status and issue date and
  // searched by client on the server.
  export default {
    name: 'InvoicesPanel',
    components: { AspBadge, AspButton, AspCheckbox, AspDataTable, AspDateInput, AspEmptyState, AspInput, AspSelect, ExportFormat, InvoicesChart, RowLine, ValidationScreen },
    props: {
      // The page's whole book, so a namesake's draft finds its label's fact
      // by client_id, whatever the list's filters show (system_3 #13001).
      clients: { type: Array, default: () => [] },
      // Bumped by the page after any change, so the list reloads.
      refreshKey: { type: Number, default: 0 },
      // The book's payments, already on the page: they say which months have
      // paid work, and how many of a month's payments still have no invoice.
      payments: { type: Array, default: () => [] },
      // The stored PayPal refund and reversal rows, and whether they were
      // read ('ok'): a payment they take back in full is left out of the
      // month's Generate (system_3 #12350 ruling 10).
      refundRows: { type: Array, default: () => [] },
      refundRowsRead: { type: String, default: 'pending' },
      // The page runs the generation and the review; these are its state.
      generating: { type: Boolean, default: false },
      generateError: { type: String, default: '' },
      reviewSummary: { type: String, default: '' },
      // A draft the editor just deleted, { id, payments, n }: it leaves a
      // line where it stood (system_3 #12301 ruling 4). `n` makes each
      // delete a change.
      deletedDraft: { type: Object, default: null },
    },
    emits: ['open', 'generate', 'status-seen'],
    data() {
      return {
        rows: [],
        // The lines deleted drafts left, as pseudo-rows; gone when ze leaves
        // the tab.
        lines: [],
        // Every invoice, unfiltered, for the export captions (null until read).
        allRows: null,
        loadError: '',
        // The list has answered once in this visit (system_3 #12316).
        listArrived: false,
        // "YYYY-MM", or '' for every month. Set once the invoices are read
        // (openMonth), unless ze has picked one by then.
        month: '',
        monthReady: false,
        monthPicked: false,
        status: '',
        issuedFrom: '',
        issuedTo: '',
        search: '',
        searchTimer: null,
        narrow: false,
        exportOpen: false,
        exportTarget: EXPORTS.csv,
        // Ids of ticked issued rows; only rows on screen (see the rows watch).
        selected: [],
        mergeDownloading: false,
        // The merged PDF's address, as last asked for.
        mergeUrl: '',
        // The merged file's format and size, remembered in this browser (#13293).
        mergeChoice: rememberedChoice('invoices'),
        mergeError: '',
        // Groups ze opened or closed this visit, by key; a group not in here
        // takes the default. Kept through a refetch, never stored (§3.145
        // Decision 3).
        openGroups: {},
        // The same while a filter is active, when every group starts open
        // (§3.17 R2). Dropped whenever the filter changes or clears, so
        // clearing it brings back zir state from before.
        filterOpen: {},
        // The "More filters" door below 640px, closed on each visit
        // (#12279; design recommendation c80911 items 3 and 4).
        moreOpen: false,
        statusOptions: [
          { value: '', label: 'All statuses' },
          ...Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
        ],
      };
    },
    computed: {
      // A fixed width on every column, the same in every group's table, so
      // the columns line up from month to month (§3.145 Decision 6). Client
      // is the identity and takes what the fixed columns leave; below its
      // 24ch floor the design system shows its cards (§3.165 Decision 1).
      // Total is the figure. Number fits the longest number in the whole
      // book, not the rows shown, so a filter never moves it; 8ch at least.
      // system_3 #12280, design ruling c81030.
      columns() {
        const book = this.allRows || this.rows;
        const longest = book.reduce((n, r) => Math.max(n, String(r.invoice_number || '').length), 8);
        return [
          { key: 'select', label: '', sortable: false, role: 'select', width: '2.5rem' },
          { key: 'invoice_number', label: 'Number', width: `calc(${longest}ch + 1.5rem)` },
          { key: 'status', label: 'Status', width: '7rem' },
          { key: 'client_name', label: 'Client', role: 'identity' },
          { key: 'service', label: 'Work done', sortable: false, width: '12.5rem' },
          { key: 'issue_date', label: 'Issued', width: '7.5rem' },
          { key: 'total_cents', label: 'Total', align: 'right', role: 'figure', width: '7.5rem' },
          // The row's door (§3.159 Decision 3, system_3 #11501).
          { key: 'actions', label: '', sortable: false, align: 'right', width: '5.5rem' },
        ];
      },
      filtered() {
        return !!(this.month || this.status || this.issuedFrom || this.issuedTo || this.search.trim());
      },
      onlyMonthFilter() {
        return !!this.month && !(this.status || this.issuedFrom || this.issuedTo || this.search.trim());
      },
      searchText() {
        return this.search.trim();
      },
      // What the door holds that is not at its default, one entry per field,
      // so each date counts as one (c80911 items 1 and 2). A day goes through
      // writtenDay, the list's own issued-date spelling, so this line never
      // writes a day differently from the rows under it (c80912 item 1).
      moreFiltersSet() {
        const set = [];
        if (this.status) set.push(`Status: ${STATUS_LABELS[this.status] || this.status}`);
        if (this.issuedFrom) set.push(`Issued from ${writtenDay(this.issuedFrom)}`);
        if (this.issuedTo) set.push(`Issued until ${writtenDay(this.issuedTo)}`);
        return set;
      },
      moreFiltersLabel() {
        const n = this.moreFiltersSet.length;
        return n ? `More filters · ${n} set` : 'More filters';
      },
      // One of ruling 4's two empty states is showing: the chosen month has
      // nothing for a search or a filter beyond the month.
      filterEmptyShown() {
        return !this.loadError && this.monthReady && this.monthRows.length === 0 && this.filtered && !this.onlyMonthFilter;
      },
      // Drafts that are waiting but not in the chosen month, from the whole
      // invoice list (#12278 ruling 3, review point 4). 0 when it is not read.
      draftsElsewhere() {
        if (!this.month || !this.allRows) return 0;
        return this.allRows.filter((r) => r.status === 'draft' && workMonth(r) !== this.month).length;
      },
      draftsElsewhereLine() {
        const n = this.draftsElsewhere;
        return n === 1 ? '1 draft is waiting in other months.' : `${n} drafts are waiting in other months.`;
      },
      // The chosen month has none, the other months have some (ruling 4,
      // review point 5). `rows` is every month's answer to the filters.
      elsewhereHeading() {
        const n = this.rows.length;
        const what = this.searchText ? `None for '${this.searchText}' with` : 'None with these filters for';
        return `${what} work done in ${this.monthName}. ${n} in other months.`;
      },
      // A month holds the invoices whose WORK was done in it, not the ones
      // issued in it: an October payment invoiced in November is October's,
      // and its draft has no issue date at all. Filtered here, on the rows
      // the server sent, since the work date is on every row.
      // The rows of the chosen month, with each line in its draft's place. A
      // line follows the filters as its draft would (review point 3); the
      // server filtered the rows, so a line is checked here.
      monthRows() {
        const gone = new Set(this.lines.map((l) => l.rowId));
        const rows = [...this.rows.filter((r) => !gone.has(r.id)), ...this.lines.filter((l) => this.lineShown(l))];
        if (!this.month) return rows;
        return rows.filter((r) => workMonth(r) === this.month);
      },
      // "All months", then every month with paid work or an invoice, newest
      // first. The chosen month stays listed even if its last row went.
      monthOptions() {
        const months = new Set(candidateMonths(this.payments));
        for (const r of this.allRows || this.rows) {
          const key = workMonth(r);
          if (key) months.add(key);
        }
        if (this.month) months.add(this.month);
        const sorted = [...months].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
        return [{ value: '', label: 'All months' }, ...sorted.map((key) => ({ value: key, label: monthLabel(key) }))];
      },
      monthName() {
        return this.month ? monthLabel(this.month) : '';
      },
      monthCandidates() {
        return this.month ? invoiceCandidates(this.payments, this.month) : [];
      },
      // What the press will do, counted before it (design ack c70970,
      // change 1): payments it will draft, and the month's drafts already
      // waiting, which it brings back for review. The server decides what is
      // really drafted; these two only feed the button's line.
      toDraft() {
        return this.monthCandidates.filter((p) => !p.invoice && !this.keptNothing(p)).length;
      },
      // Left out of what the month's Generate drafts, as the server leaves
      // them out (`left_out`): no live invoice, and nothing kept. Counted for
      // the line only; the month stays in the select.
      leftOut() {
        return this.monthCandidates.filter((p) => !p.invoice && this.keptNothing(p)).length;
      },
      followers() {
        return this.refundRowsRead === 'ok' ? rowsByPayment(this.refundRows) : new Map();
      },
      draftsWaiting() {
        if (!this.month) return 0;
        // The month's drafts, from the invoice list once it is read; until
        // then, the drafts its payments are on (one over two payments counts
        // once).
        // A draft that covers no payment is not one (system_3 #12318
        // ruling 5): it cannot be issued, so the review leaves it out.
        if (this.allRows) return this.allRows.filter((r) => r.status === 'draft' && r.payment_count !== 0 && workMonth(r) === this.month).length;
        return new Set(this.monthCandidates.filter((p) => p.invoice && p.invoice.status === 'draft').map((p) => p.invoice.id)).size;
      },
      generateCount() {
        return this.toDraft + this.draftsWaiting;
      },
      generateLabel() {
        if (!this.month) return 'Generate invoices';
        const d = this.draftsWaiting;
        if (this.toDraft === 0 && d > 0) return `Review ${d} draft${d === 1 ? '' : 's'} for ${this.monthName}`;
        return `Generate invoices for ${this.monthName}`;
      },
      generateScope() {
        if (!this.month) return 'Choose a month to generate its invoices.';
        const n = this.toDraft;
        const d = this.draftsWaiting;
        if (n === 0 && d === 0) {
          // A month with no paid work at all is not "every payment invoiced".
          const invoiced = this.monthCandidates.length - this.leftOut;
          if (this.leftOut) return monthLeftOutLine(this.monthName, this.leftOut, invoiced);
          return this.monthCandidates.length
            ? `Every paid-work payment in ${this.monthName} has an invoice.`
            : `No paid-work payments in ${this.monthName}.`;
        }
        const parts = [];
        if (n) parts.push(`${n} payment${n === 1 ? '' : 's'} to draft`);
        if (d) parts.push(`${d} draft${d === 1 ? '' : 's'} waiting`);
        return parts.join(' · ');
      },
      // The label's facts, from the page's book (system_3 #13001 ruling 1).
      clientFacts() {
        return clientFacts(this.clients);
      },
      groups() {
        return groupInvoicesByMonth(this.monthRows.map((r) => this.withLabel(r)));
      },
      // The groups that are open now. Filtered: every group, unless ze closed
      // one (§3.17 R2). Otherwise zir own choice, or the default: Drafts, the
      // newest month, and a lone group (§3.145 Decision 3, §3.17 R3).
      openKeys() {
        const newestMonth = (this.groups.find((g) => g.key !== DRAFTS_GROUP) || {}).key;
        const open = new Set();
        for (const g of this.groups) {
          let on;
          if (this.filtered) on = g.key in this.filterOpen ? this.filterOpen[g.key] : true;
          else if (g.key in this.openGroups) on = this.openGroups[g.key];
          else on = this.groups.length === 1 || g.key === DRAFTS_GROUP || g.key === newestMonth;
          if (on) open.add(g.key);
        }
        return open;
      },
      // The rows ze can see: a folded group's rows are not shown (§3.129).
      shownRows() {
        return this.groups.filter((g) => this.openKeys.has(g.key)).flatMap((g) => g.rows.filter((r) => !r.line));
      },
      // Only an issued invoice has a stored PDF the merge accepts: a draft has
      // none yet, and a cancelled one's PDF carries no cancellation mark.
      shownIssued() {
        return this.shownRows.filter((r) => r.status === 'issued');
      },
      hasUnselectable() {
        return this.shownRows.some((r) => r.status !== 'issued');
      },
      allShownSelected() {
        return this.shownIssued.length > 0 && this.shownIssued.every((r) => this.selected.includes(r.id));
      },
      someShownSelected() {
        return !this.allShownSelected && this.shownIssued.some((r) => this.selected.includes(r.id));
      },
      // What the file will hold, where ze clicks (§3.114); the ticks are up
      // in the list, so the count is restated here.
      mergeScope() {
        // The file's own word, as the button says it: PDF and Image PDF are
        // both a PDF; PNG and JPEG are not (#13293, design ack c86824 1).
        const word = this.mergeChoice.format === 'image-pdf' ? 'PDF' : formatLabel(this.mergeChoice.format);
        const n = this.selected.length;
        if (n === 0) return `Select issued invoices in the list to get them in one ${word}.`;
        const scope = n === 1 ? `1 selected invoice in one ${word}.` : `${n} selected invoices in one ${word}, in number order.`;
        // A picture format adds its size and shape (#13293, c83384 1).
        return withTail(scope, this.mergeChoice);
      },
      // "Invoice list (single PDF)", or the chosen format (§3.159 Decision 2).
      mergeButtonLabel() {
        return `Invoice list (single ${formatLabel(this.mergeChoice.format)})`;
      },
      // The CSV holds every numbered invoice (server: `number IS NOT NULL`;
      // invoice_number is set with number at issue and never cleared), the
      // ZIP every issued one (server: `status = 'issued'`).
      csvCount() {
        return this.allRows ? this.allRows.filter((r) => r.invoice_number != null && r.invoice_number !== '').length : null;
      },
      zipCount() {
        return this.allRows ? this.allRows.filter((r) => r.status === 'issued').length : null;
      },
      // Each names its scope, "all months", the month control's own word for
      // no filter: the list above may show one month while the files hold
      // every one (system_3 #14323, UX walk AM.3; D2, §3.159 Decision 2).
      csvScope() {
        const n = this.csvCount;
        if (n === null) return 'Issued and cancelled invoices from all months, one row each. Drafts are left out.';
        // At 0 the button is disabled and this line is the reason (design_agent
        // on #9948, §3.114): issuing an invoice is what enables it.
        if (n === 0) return 'No issued or cancelled invoices yet.';
        return `${n === 1 ? '1 invoice from all months, one row' : `${n} invoices from all months, one row each`}: issued and cancelled. Drafts are left out.`;
      },
      zipScope() {
        const n = this.zipCount;
        if (n === null) return 'Issued invoices from all months, one PDF each, in a ZIP. Cancelled ones and drafts are left out.';
        if (n === 0) return 'No issued invoices yet.';
        return `${n === 1 ? '1 PDF' : `${n} PDFs`} from all months, in a ZIP: issued invoices only. Cancelled ones and drafts are left out.`;
      },
    },
    watch: {
      // A new Format or Size clears what was said about the last file
      // (#13293; #12298 ruling 4).
      mergeChoice() {
        this.mergeError = '';
      },
      // The selection never holds a row the owner cannot see (§3.25): a
      // filter change, a reload or a folded group unselects rows that left the
      // view, so the count on the button only ever counts rows on screen
      // (§3.145 Decision 5).
      shownIssued(rows) {
        const visible = new Set(rows.map((r) => r.id));
        const kept = this.selected.filter((id) => visible.has(id));
        if (kept.length !== this.selected.length) this.selected = kept;
      },
      // The month filters rows already here, so nothing is fetched; the folds
      // start over as for any other filter (§3.17 R2).
      month() {
        this.filterOpen = {};
        this.$emit('status-seen');
      },
      // The draft's row, as it stood, becomes its line; focus goes to the
      // line (review point 1), after the dialog has handed it back.
      deletedDraft(d) {
        if (!d) return;
        const row = this.rows.find((r) => r.id === d.id);
        if (!row) return;
        const key = `line:${d.id}`;
        this.lines = [...this.lines.filter((l) => l.rowId !== d.id), { ...row, id: key, rowId: d.id, line: { kind: 'deleted', text: draftDeletedText(d.payments) } }];
        const go = () => {
          const el = this.$el && this.$el.querySelector(`[data-line-key="${key}"]`);
          if (el && document.activeElement !== el) el.focus();
        };
        this.$nextTick(() => {
          go();
          setTimeout(go, 0);
        });
      },
      status: 'onFilterChange',
      issuedFrom: 'onFilterChange',
      issuedTo: 'onFilterChange',
      // After a save, a group that gained a row opens and the row is brought
      // into view (§3.145 Decision 2): an issued draft lands in its month.
      async refreshKey() {
        const before = this.groupOfRow();
        await this.load();
        this.reveal(before);
        this.loadCounts();
      },
      search() {
        clearTimeout(this.searchTimer);
        this.filterOpen = {};
        this.$emit('status-seen');
        this.searchTimer = setTimeout(() => this.load(), 250);
      },
    },
    created() {
      // One per read: the list and its counts (system_3 #12320).
      this.listRead = latestRead();
      this.countsRead = latestRead();
    },
    mounted() {
      this.load();
      this.loadCounts().then(() => this.openMonth());
      // The same 640px switch as PaymentsPanel: cards below it, the table above.
      this.narrowQuery = window.matchMedia('(max-width: 640px)');
      this.narrow = this.narrowQuery.matches;
      this.onNarrowChange = (e) => {
        this.narrow = e.matches;
      };
      this.narrowQuery.addEventListener('change', this.onNarrowChange);
      // A filter already set when the tab mounts lands visible.
      if (this.moreFiltersSet.length) this.moreOpen = true;
    },
    beforeUnmount() {
      clearTimeout(this.searchTimer);
      if (this.narrowQuery) this.narrowQuery.removeEventListener('change', this.onNarrowChange);
    },
    methods: {
      keptNothing(payment) {
        const rows = this.followers.get(payment.id);
        return Boolean(rows) && nothingKept(payment, rows);
      },
      writtenDay,
      formatMoney,
      // Opens on the newest month, not after this one, with something waiting:
      // paid work without an invoice, or a draft (filed by its work month, as
      // the list files it). That is the question the page is asked ("is this
      // month done?"); with nothing waiting it opens on every month, as it
      // always did. Once, when the tab loads and its invoices are read, and
      // never over a month ze picked (design ack c70970; #12278 ruling 7 and
      // review points 2-3). If the read failed, the drafts come from the
      // payments, as before.
      openMonth() {
        if (this.monthReady) return;
        if (!this.monthPicked) this.month = openingMonth(this.payments, this.allRows, monthOf(new Date()));
        this.monthReady = true;
      },
      pickMonth(value) {
        this.monthPicked = true;
        this.monthReady = true;
        this.month = value;
      },
      // "Show all months" is a pick like any other (ruling 3).
      showAllMonths() {
        this.pickMonth('');
      },
      isLine,
      // A deleted draft's line is shown while the filters would show the
      // draft: a draft has no issue date and only the Draft status.
      lineShown(l) {
        if (this.status && this.status !== 'draft') return false;
        if (this.issuedFrom || this.issuedTo) return false;
        const q = this.search.trim().toLowerCase();
        return !q || String(l.client_name || '').toLowerCase().includes(q);
      },
      // "Issued November 2026 · 4 invoices", "Drafts · 2": a month head names
      // which month it is, the issue month (#12278 ruling 1, amending §3.145
      // Decision 4). The count is the rows the group renders.
      summaryOf(group) {
        const n = group.rows.filter((r) => !r.line).length;
        if (group.key === DRAFTS_GROUP) return `${group.label} · ${n}`;
        return `Issued ${group.label} · ${n} ${n === 1 ? 'invoice' : 'invoices'}`;
      },
      // Records only zir own toggles: a change the page made itself (a
      // filter, a default) already matches what `openKeys` says.
      onToggle(key, event) {
        const open = event.target.open;
        if (open === this.openKeys.has(key)) return;
        if (this.filtered) this.filterOpen = { ...this.filterOpen, [key]: open };
        else this.openGroups = { ...this.openGroups, [key]: open };
      },
      // Any change of filter starts every group open again (§3.17 R2), and
      // clearing the last one brings back zir state from before.
      onFilterChange() {
        this.filterOpen = {};
        this.$emit('status-seen');
        this.load();
      },
      groupOfRow() {
        const map = new Map();
        for (const g of this.groups) for (const r of g.rows) if (!r.line) map.set(r.id, g.key);
        return map;
      },
      reveal(before) {
        const moved = [];
        for (const g of this.groups) for (const r of g.rows) if (!r.line && before.get(r.id) !== g.key) moved.push({ id: r.id, key: g.key });
        if (!moved.length) return;
        const open = { ...this.openGroups };
        for (const m of moved) open[m.key] = true;
        this.openGroups = open;
        this.$nextTick(() => {
          const el = this.$el.querySelector(`[data-invoice-id="${moved[0].id}"]`);
          if (el) el.scrollIntoView({ block: 'nearest' });
        });
      },
      onMoreToggle(e) {
        if (this.narrow) this.moreOpen = e.target.open;
      },
      // To Export, focus on the one action the selection is for (c80911
      // item 6). Focus scrolls it in; the heading leads so its caption shows.
      goToExport() {
        const heading = this.$el.querySelector('#export-heading');
        if (heading) heading.scrollIntoView({ block: 'start' });
        const button = this.$el.querySelector('[data-test="download-merged"]');
        if (button) button.focus({ preventScroll: true });
      },
      async load() {
        // Only the newest read's answer or failure is used: a slower answer
        // to an earlier search must not replace a newer one, and the rows on
        // screen stay until the newest arrives (system_3 #12320 rulings 1, 3).
        const current = this.listRead.start();
        const params = {};
        if (this.status) params.status = this.status;
        if (this.issuedFrom) params.issued_from = this.issuedFrom;
        if (this.issuedTo) params.issued_to = this.issuedTo;
        if (this.search.trim()) params.q = this.search.trim();
        try {
          const rows = await listInvoices(params);
          if (!current()) return;
          this.rows = rows;
          this.listArrived = true;
          this.loadError = '';
        } catch (err) {
          if (!current()) return;
          this.loadError = errorOf(err).message;
        }
      },
      retryLoad() {
        this.load();
        this.loadCounts();
      },
      // The captions fall back to their count-free wording if this read
      // fails; the list's own error line already reports a broken server.
      async loadCounts() {
        const current = this.countsRead.start();
        try {
          const all = await listInvoices({});
          if (!current()) return;
          this.allRows = all;
        } catch {
          if (!current()) return;
          this.allRows = null;
        }
      },
      startExport(kind) {
        this.exportTarget = EXPORTS[kind];
        this.exportOpen = true;
      },
      // Through the validation screen like the other exports: the merge route
      // runs the same §5 check. The selection is kept afterwards, since a
      // download changes no row.
      startMerge() {
        if (this.selected.length === 0 || this.mergeDownloading) return;
        this.mergeError = '';
        const ids = [...this.selected].sort((a, b) => a - b);
        this.exportTarget = { url: invoicesMergedPdfUrl(ids), filename: 'Rechnungen.pdf', merge: true, as: wireOf(this.mergeChoice) ? { ...this.mergeChoice } : null };
        this.mergeUrl = this.exportTarget.url;
        this.exportOpen = true;
      },
      // By the file the event names, not by the export on screen when it
      // ends: closed while the merged PDF downloads and then opened for the
      // CSV, the screen still ends the PDF's download (system_3 #12322
      // ruling 6).
      onDownloading(on, url) {
        if (url && url === this.mergeUrl) this.mergeDownloading = on;
      },
      onDownloadFailed(message, url) {
        if (url && url === this.mergeUrl) this.mergeError = message;
      },
      toggle(id, on) {
        if (this.mergeDownloading) return;
        this.selected = on ? [...new Set([...this.selected, id])] : this.selected.filter((x) => x !== id);
      },
      selectAllShown(on) {
        if (this.mergeDownloading) return;
        const ids = this.shownIssued.map((r) => r.id);
        this.selected = on ? [...new Set([...this.selected, ...ids])] : this.selected.filter((id) => !ids.includes(id));
      },
      serviceLabel(row) {
        const from = writtenDay(row.service_date_from);
        const to = writtenDay(row.service_date_to);
        return to && to !== from ? `${from} – ${to}` : from || '—';
      },
      // A draft has no number yet, so it is named by its client (UX walk
      // AM4, system_3 #11021), with "Draft" for the rare one missing both.
      // The table's Number cell no longer shows it (a draft reads "—" there
      // and its client sits in Client, system_3 #12280); it names the
      // door's accessible name and leads the phone draft card.
      identityOf(row) {
        return row.invoice_number || row.client_name || 'Draft';
      },
      // A draft whose client has a namesake in the page's book carries its
      // label (system_3 #13001 ruling 1): the name part is the row's own
      // client_name, the name the search matched, and the fact is the book's.
      // client_name becomes the label as shown, so sorting by Client orders
      // by name, then fact; client_plain keeps the name alone. An issued or
      // cancelled row, a draft with no client, and one whose client the book
      // does not hold, are left as they are.
      withLabel(row) {
        if (row.line || row.status !== 'draft' || !row.client_name || row.client_id == null) return row;
        const fact = this.clientFacts.get(row.client_id);
        if (!fact) return row;
        return { ...row, client_plain: row.client_name, client_fact: fact, client_name: `${row.client_name} (${fact})` };
      },
      // The door's accessible name (system_3 #13001 ruling 3). An issued or
      // cancelled invoice is named by its number. A draft is named by its
      // client, its work and its total, so two drafts of one client differ
      // when anything their rows show differs; with no work start, the work
      // part is left out.
      doorName(row) {
        if (row.invoice_number) return `Open ${row.invoice_number}`;
        const parts = [row.client_name ? `Open draft for ${row.client_name}` : 'Open draft'];
        if (row.service_date_from) parts.push(`work done ${this.serviceLabel(row)}`);
        parts.push(this.formatMoney(row.total_cents, row.currency));
        return parts.join(', ');
      },
      statusLabel(s) {
        return STATUS_LABELS[s] || s;
      },
      // The app's own words for the badge's tooltip and description, or none
      // (system_3 #12291): an empty tip draws no legend.
      statusTip(s) {
        return STATUS_TIPS[s] || '';
      },
      statusTone(s) {
        return { draft: 'neutral', issued: 'positive', cancelled: 'negative' }[s] || 'neutral';
      },
    },
  };
</script>

<style scoped>
  /* The failed-read line and its "Try again" (system_3 #12316). */
  .unread {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
  }

  .unread .error {
    margin: 0;
  }

  /* A tick box's target was the box itself, 16px square, standing alone with
     no label: small in both dimensions, so it takes the 44px house target
     (§3.99 tier 2; UX walk AM9, system_3 #11027). The label that wraps the
     input takes the size, so a tap anywhere in it toggles; the box draws as
     before. */
  .invoice-card__select :deep(.checkbox),
  .select-cell :deep(.checkbox) {
    min-width: 44px;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .invoices-panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* Wide: one captioned row, search widest (#8399 spec §3.2). The row wraps
     by its own content, not at a breakpoint (design_agent on #9968, §3.122
     P2): where four do not fit, Client | Status sit above the date pair.
     Status keeps the width its longest option needs on one line ("All
     statuses": 134px measured at the desktop text size, 146px below 768px
     where it is --text-base; it wrapped at 94px in the old grid, operator
     c61550). */
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    align-items: end;
  }

  /* Phone first (§3.122 P1): the month at full width, then Generate at full
     width with its line under it, then the other filters (design ack c70970).
     From 640px the month keeps the left of its row and Generate takes the
     right (§3.159 Decisions 4 and 5). The filter row below is as it was. */
  .toolbar,
  .period {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .generate {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
  }

  .generate__scope,
  .status-line {
    margin: 0;
    font-size: var(--text-sm);
  }

  /* Ruling 3's line: the sentence, then its link button on the same line
     where it fits (#12278). */
  .elsewhere {
    margin: 0;
    font-size: var(--text-sm);
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: var(--space-sm);
  }

  @media (min-width: 640px) {
    .period {
      flex-direction: row;
      align-items: flex-start;
      justify-content: space-between;
    }

    /* Stands in for the picker's caption, so the button sits on the picker's
       line and its scope hangs under it. */
    .generate::before {
      content: '\00a0';
      font-size: var(--text-sm);
    }

    .filter-field--month {
      flex: 0 0 auto;
      width: 11rem;
    }

    .generate {
      align-items: flex-end;
      text-align: right;
    }
  }

  .filter-field--search {
    flex: 2 1 14rem;
  }

  .filter-field--status {
    flex: 0 0 auto;
    width: 9.5rem;
  }

  .filter-dates {
    flex: 2 1 18rem;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-sm);
    align-items: end;
  }

  .filter-field {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    min-width: 0;
  }

  .filter-field__caption {
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .filter-field--search :deep(input) {
    min-height: 34px;
  }

  .full-select :deep(.select) {
    display: flex;
    width: 100%;
  }

  .full-select :deep(.select__trigger) {
    min-width: 0;
  }

  .caption {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
  }

  .select-cell {
    display: inline-flex;
    align-items: center;
  }

  /* A row with no tick box holds the box's 44px, so a draft or cancelled
     row is as tall as an issued one (system_3 #12280). */
  .select-cell--empty {
    min-width: 44px;
    min-height: 44px;
    vertical-align: middle;
  }

  /* The row's last column: the door, flush with the row's right edge
     (§3.159 Decision 3). */
  .row-actions {
    display: flex;
    justify-content: flex-end;
  }

  /* A button keeps its label whole: in a column too narrow for it, it would
     otherwise shrink and cut its own text. */
  .row-actions :deep(.btn) {
    flex: none;
  }

  /* §3.145: one fold per group. The layout is fixed and every column has a
     width, so the columns line up from one month's table to the next. */
  .invoice-group__summary {
    font-weight: 600;
  }

  /* The table's caption repeats the fold head right above it, so it is
     kept for a screen reader and not drawn (system_3 #12277 ruling 1). The
     design system draws any caption it is passed and has no hidden form, so
     the app hides it here (an app-layer override, as §3.114 makes for
     AspSegmented). */
  .invoice-group :deep(.data-table__caption) {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .invoice-group > :deep(*:not(summary)) {
    margin-top: var(--space-xs);
  }

  .invoice-group :deep(table) {
    table-layout: fixed;
    width: 100%;
  }

  .select-all {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--space-md);
    row-gap: var(--space-2xs);
  }

  /* The count and its link wrap as one unit (c80911 item 6): beside Select
     all where they fit, on the row under it where they do not. */
  .selected-line {
    margin: 0;
    display: inline-flex;
    align-items: baseline;
    gap: var(--space-sm);
    white-space: nowrap;
  }

  /* At 640px and up the door is a plain wrapper that takes no box, so Status
     and the dates stay items of the filter row (#9968). */
  div.more-filters {
    display: contents;
  }

  .invoice-cards {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .invoice-cards__item {
    display: flex;
    align-items: stretch;
    gap: var(--space-2xs);
  }

  /* A 44px gutter on every card: the checkbox's hit area on an issued card,
     blank on a draft or cancelled one, so every number starts on one edge. */
  .invoice-card__select {
    flex: 0 0 44px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .invoice-card__select :deep(.checkbox) {
    width: 44px;
    min-height: 44px;
    justify-content: center;
  }

  .invoice-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    width: 100%;
    text-align: left;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-subtle, currentColor);
    border-radius: var(--radius-lg);
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: inherit;
  }

  .invoice-cards__item .invoice-card {
    flex: 1 1 auto;
    min-width: 0;
  }

  /* Below 640px a line is a card of the list (system_3 #12301 ruling 8). */
  .invoice-cards__item--line > .row-line {
    flex: 1 1 auto;
    min-width: 0;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-subtle, currentColor);
    border-radius: var(--radius-lg);
  }

  .invoice-card:hover {
    border-color: var(--brand-primary);
  }

  .invoice-card__end {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--space-sm);
  }

  .card-door {
    white-space: nowrap;
  }

  .invoice-card__row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .invoice-card__row strong {
    font-weight: var(--font-weight-bold);
  }

  /* An issued or cancelled number is always short; a draft's identity is
     its client name instead (identityOf, UX walk AM4) and can be long. */
  .invoice-identity {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* A namesake's fact is one piece after its name: it starts the next line
     when the label does not fit, never breaking inside, unless it alone is
     wider than its place, when it wraps anywhere rather than run into the
     next column. The name's own ink and weight; never cut (system_3 #13001
     ruling 2, §3.175 Decision 1). */
  .client-fact {
    display: inline-block;
    max-width: 100%;
    overflow-wrap: anywhere;
  }

  .invoice-card__client {
    overflow-wrap: anywhere;
  }

  /* Work done + issue date (UX walk AM4): longer than the old unlabelled
     work date alone, so it wraps rather than pushing the amount off the
     card; the amount (a flex sibling, not in flow with it) stays put. */
  /* The phone card's dates (UX walk AM4): the work date, then the issue
     date once there is one; a draft has none yet. */
  .invoice-card__dates {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .muted {
    color: var(--text-muted);
  }

  .amount {
    font-variant-numeric: tabular-nums;
  }

  /* A cancelled invoice's total is not owed: muted and struck through, in
     the table and on the card (system_3 #12280). */
  .total--cancelled {
    color: var(--text-muted);
    text-decoration: line-through;
  }

  /* "Go to Export" scrolls the heading to the top; below 768px it clears
     the fixed 58px phone bar (App.vue, #11664). */
  .export-group h3 {
    margin: 0 0 var(--space-sm);
    scroll-margin-top: calc(var(--space-lg) - 10px + 44px + var(--space-sm));
  }

  /* The three files are one width in every state (system_3 #12279 ruling
     4): equal tracks, each button filling its own, so no label or caption
     sizes a button. Before, each sized to its label (178, 178, 234px at
     1440), and on a phone the one-PDF button shrank to its shorter caption
     once something was ticked (358 to 313px). The tracks wrap where three
     do not fit. start: a button with a caption under it is taller than a
     bare one, and must not stretch its neighbours to match. */
  .exports {
    display: grid;
    grid-template-columns: repeat(auto-fill, 20rem);
    align-items: start;
    column-gap: var(--space-sm);
    /* No row gap: a column whose first row is empty (the CSV's, the ZIP's)
       must not gain one above its button. Each column's own bottom margin
       spaces a wrapped line instead, and this takes the last one back. */
    row-gap: 0;
    margin-bottom: calc(-1 * var(--space-sm));
  }

  /* A file's controls, button and caption as one column (the same rules as
     #9948's), in three rows shared across the line (system_3 #13899): the
     merged PDF's Format and Size fill the first row, so all three buttons
     start on the second, whatever the columns above them hold. Where the
     columns wrap, each line has its own three rows, and a line with no
     controls on it has an empty first row of no height. */
  .export {
    display: grid;
    grid-row: span 3;
    grid-template-rows: subgrid;
    row-gap: 0;
    align-items: start;
    margin-bottom: var(--space-sm);
  }

  /* The space ExportFormat's own margin and the old column gap gave. */
  .export > .export__format {
    grid-row: 1;
    margin-bottom: calc(var(--space-xs) + var(--space-2xs));
  }

  .export > .export__button {
    grid-row: 2;
  }

  .export > .export__scope {
    grid-row: 3;
    margin-top: var(--space-2xs);
  }

  .exports :deep(button) {
    width: 100%;
  }

  .export__scope {
    margin-bottom: 0;
    font-size: var(--text-sm);
  }

  .export-group > .error {
    margin-top: var(--space-sm);
  }

  .error {
    margin: 0;
  }

  .nowrap {
    white-space: nowrap;
  }

  @media (max-width: 640px) {
    .filters {
      display: grid;
      grid-template-columns: 1fr 1fr;
    }

    .filter-field--search,
    .filter-field--status,
    .filter-dates,
    .more-filters,
    .more-filters__set {
      grid-column: 1 / -1;
    }

    /* The door: a full-width secondary-button skin on the global
       .fold-summary (44px, the turning caret), as Transactions' "Add or
       import" (PaymentsPanel.vue). Open, it stacks what it holds, spaced by
       margins: a details element's own display does not lay out its
       content on every engine. */
    details[open] > .more-filters__summary,
    details.more-filters > .filter-field--status {
      margin-bottom: var(--space-sm);
    }

    .more-filters__summary {
      justify-content: center;
      padding: var(--space-xs) var(--space-md);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-md);
      background: var(--surface-elevated);
      color: var(--text-body);
      font-weight: var(--font-weight-medium);
    }

    .more-filters__summary:hover {
      border-color: var(--brand-primary);
      color: var(--brand-primary-hover);
    }

    .more-filters__summary:focus-visible {
      outline: none;
      box-shadow: var(--shadow-focus);
    }

    .more-filters__set {
      margin: 0;
      font-size: var(--text-sm);
    }

    .filter-field--status {
      width: auto;
    }

    .exports {
      grid-template-columns: 1fr;
    }
  }
</style>
