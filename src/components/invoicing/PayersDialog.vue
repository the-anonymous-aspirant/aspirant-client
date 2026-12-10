<template>
  <!-- Every exit asks first when a payer was ticked or a name changed
       (system_3 #11671, §3.166; A1's guard). -->
  <AspModal :open="open" title="Add payers to your client book" size="md" @update:open="onOpenChange">
    <div class="payers" data-test="payers-dialog">
      <p class="payers__lead">Select the people who are your clients. Each one's payments are linked to their client.</p>
      <ul class="payer-rows">
        <!-- §3.114 card grammar, as the N26 review (§3.127 Decision 6):
             checkbox first, payer top-left, count and total top-right, the
             dates muted beneath. Payer names come from outside payers: text
             interpolation only, never v-html. -->
        <li v-for="row in candidates" :key="row.key" class="payer-row" data-test="payers-row" :data-key="row.key">
          <AspCheckbox
            :model-value="stateOf(row).checked"
            :disabled="saving"
            :aria-label="`Add ${row.payer} to your client book`"
            data-test="payers-row-check"
            @update:model-value="setState(row, { checked: $event })"
          />
          <div class="payer-row__body">
            <div class="payer-row__top">
              <span class="payer-row__payer">{{ row.payer }}</span>
              <span class="nowrap payer-row__total" data-test="payers-row-total">{{ totalLine(row) }}</span>
            </div>
            <span class="payer-row__muted" data-test="payers-row-dates">{{ datesLine(row) }}</span>
            <!-- A hint, not a decision: the row keeps its place and stays
                 unticked like every other (system_3 #11507, Design ack
                 c71154). A plain company name is never flagged. -->
            <span v-if="notAClient(row)" class="payer-row__muted" data-test="payers-row-not-client">Looks like a card payment or an online service, not a client.</span>
            <div v-if="stateOf(row).checked" class="payer-row__name">
              <SuggestField
                :ref="`name-${row.key}`"
                :model-value="stateOf(row).name"
                label="Client name"
                placeholder="Choose or type a name"
                :options="optionsFor(stateOf(row).name)"
                data-test="payers-row-name"
                @update:model-value="setState(row, { name: $event, resolvedAsNew: false, second: false, rowAsNew: false })"
              >
                <!-- A refusal of this row's name is said here, at its field
                     (system_3 #13288 ruling 2), and the book line is not drawn
                     beside it (ruling 1). Both return at the next edit. -->
                <p v-if="rowErrors[row.key]" class="payer-row__error refusal" role="alert" data-test="payers-row-error">{{ rowErrors[row.key] }}</p>
                <!-- A refusal because the client exists keeps its one button,
                     "Use" that client (system_3 #12360 ruling 8). -->
                <PayerBookLine
                  v-if="!rowErrors[row.key] || rowOffers[row.key]"
                  :match="matchOf(row)"
                  :name="stateOf(row).name"
                  new-line="Not in your client book yet: it will be added."
                  test-prefix="payers-row-book"
                  :as-new="stateOf(row).resolvedAsNew"
                  :repeat="plan.repeat[row.key] || ''"
                  :keeps-first-email="!!plan.keepsFirstEmail[row.key]"
                  :refused="rowOffers[row.key] || null"
                  :row-above="rowAboveOf(row)"
                  :row-as-new="stateOf(row).rowAsNew"
                  @use="(c) => useClient(row, c)"
                  @add-new="setState(row, { resolvedAsNew: true })"
                  @add-second="setState(row, { second: true })"
                  @use-row="setState(row, { name: rowAboveOf(row), resolvedAsNew: false, second: false, rowAsNew: false })"
                  @add-new-row="setState(row, { rowAsNew: true })"
                />
              </SuggestField>
              <p v-if="paypalEmailNote(row)" class="payer-row__muted" data-test="payers-row-paypal">{{ paypalEmailNote(row) }}</p>
              <p v-if="ibanNote(row)" class="payer-row__muted" data-test="payers-row-iban">{{ ibanNote(row) }}</p>
            </div>
          </div>
        </li>
      </ul>
      <!-- What the list leaves out is said, never hidden (§3.142 Decision 5,
           D2): one muted line naming only the kinds present. -->
      <p v-if="notListedLine" class="payers__muted" data-test="payers-not-listed">{{ notListedLine }}</p>
    </div>
    <template #footer>
      <div class="payers-footer">
        <UnsentAsk v-if="unsentAsking" @keep="keepEditing" @discard="discardUnsent" />
        <!-- The refusal is said above the buttons (system_3 #12298 ruling
             2); every tick and name stays as ze left it (D13). -->
        <ModalActions v-else :refusal="error" refusal-test="payers-error">
          <AspButton variant="secondary" :disabled="saving" data-test="payers-cancel" @click="onOpenChange(false)">Cancel</AspButton>
          <AspButton ref="saveButton" :loading="saving" :disabled="!!blockedCaption" data-test="payers-save" @click="save">
            Add to client book ({{ plan.clients }})
          </AspButton>
        </ModalActions>
        <!-- States what enables the primary (§3.114). -->
        <p v-if="blockedCaption" class="payers-footer__note" data-test="payers-save-hint">{{ blockedCaption }}</p>
      </div>
    </template>
  </AspModal>
</template>

<script>
  import { AspButton, AspCheckbox, AspModal } from '@aspirant/design-system';
  import ModalActions from './ModalActions.vue';
  import UnsentAsk from './UnsentAsk.vue';
  import { unsentGuard } from './unsentGuard.js';
  import PayerBookLine from './PayerBookLine.vue';
  import SuggestField from './SuggestField.vue';
  import { closeCase, looksLikeCardPaymentOrService, matchPayer, nameContains, normalizeName } from './payerMatch.js';
  import { addPayers, errorOf, formatMoney, writtenDay } from './api.js';
  import { focusAfterRefusal } from './refusalFocus.js';
  import { refusalOf } from './refusals.js';

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // §3.142 Decisions 5-6: imported payers join the client book only when ze
  // ticks them. The server groups the rows and tidies each name; every row
  // starts unticked, because no rule can tell a client from a bank or zir own
  // other account. One save adds the clients and links their payments, all or
  // nothing.
  export default {
    name: 'PayersDialog',
    components: { AspButton, AspCheckbox, AspModal, ModalActions, PayerBookLine, SuggestField, UnsentAsk },
    mixins: [unsentGuard],
    props: {
      open: { type: Boolean, default: false },
      // listPayerCandidates().payers, in the server's order (most payments first).
      candidates: { type: Array, default: () => [] },
      // listPayerCandidates().leftOut.
      leftOut: { type: Object, default: () => ({}) },
      // The client book, for Decision 3's line and the name list.
      clients: { type: Array, default: () => [] },
    },
    emits: ['update:open', 'saved'],
    data() {
      // rowErrors: row key -> the refusal of that row's name (system_3 #13288).
      // rowOffers: row key -> the client a 409 client_exists carried for that
      // row, offered there; carriedClients: each such client, matched against
      // with the book until the dialog closes (#12360 ruling 8).
      return { rowState: {}, rowErrors: {}, rowOffers: {}, carriedClients: [], saving: false, error: '' };
    },
    computed: {
      // While Save runs, no exit closes and none asks.
      unsentBusy() {
        return this.saving;
      },
      tickedRows() {
        return this.candidates.filter((row) => this.stateOf(row).checked);
      },
      // The client book, and after it any client a refused Save carried.
      book() {
        const extra = this.carriedClients.filter((c) => !this.clients.some((x) => x.id === c.id));
        return extra.length ? [...this.clients, ...extra] : this.clients;
      },
      // The first ticked row Save cannot act on yet, in list order.
      blockedCaption() {
        if (!this.tickedRows.length) return 'Select at least one payer';
        for (const row of this.tickedRows) {
          const s = this.stateOf(row);
          const m = this.matchOf(row);
          const name = s.name.trim();
          if (this.rowOffers[row.key]) return `Choose Use for ${name}, or change the name.`;
          if (m.state === 'empty') return `Enter a client name for ${row.payer}`;
          if (m.state === 'several' && !this.plan.repeat[row.key]) return `Choose a client for ${name}`;
          if (m.state === 'close' && !s.resolvedAsNew && !this.plan.repeat[row.key]) return `Choose Use or Add for ${name}`;
          if (this.rowAboveOf(row) && !s.rowAsNew) return `Choose Use or Add for ${name}`;
        }
        return '';
      },
      // What Save does with the ticked rows (system_3 #12319, §3.142 Decision
      // 4): rows whose new names are the same are one client, unless ze chose
      // "Add as a second …" on a later one. `repeat` marks each such later
      // row ('joined' or 'second'); `clients` counts the different clients
      // the ticked rows end at, new or in the book, for the button.
      plan() {
        const repeat = {};
        const keepsFirstEmail = {};
        const ends = new Set();
        const groups = {}; // normalised new name -> the PayPal email the client keeps
        for (const row of this.tickedRows) {
          const s = this.stateOf(row);
          const m = this.matchOf(row);
          if (m.state === 'empty') continue;
          if (m.state === 'same') {
            ends.add(`client:${m.client.id}`);
            continue;
          }
          const key = normalizeName(s.name);
          if (!(key in groups)) {
            // The first row of the name, whatever its own state: a close name
            // still to be chosen is counted as the client it will add.
            groups[key] = row.paypal_email || '';
            ends.add(`new:${key}`);
            continue;
          }
          if (s.second) {
            repeat[row.key] = 'second';
            ends.add(`second:${row.key}`);
            continue;
          }
          repeat[row.key] = 'joined';
          if (!groups[key]) groups[key] = row.paypal_email || '';
          else if (row.paypal_email && row.paypal_email.toLowerCase() !== groups[key].toLowerCase()) keepsFirstEmail[row.key] = true;
        }
        return { repeat, keepsFirstEmail, clients: ends.size };
      },
      notListedLine() {
        const l = this.leftOut || {};
        const parts = [];
        if (l.paypal_to_n26) parts.push(plural(l.paypal_to_n26, 'transfer from PayPal to N26', 'transfers from PayPal to N26'));
        if (l.other_category) parts.push(`${plural(l.other_category, 'payment', 'payments')} marked Gift, Loan, Refund or Other`);
        if (l.no_name) parts.push(`${plural(l.no_name, 'payment', 'payments')} with no payer name or email`);
        return parts.length ? `Not listed: ${parts.join(', ')}.` : '';
      },
    },
    watch: {
      open(isOpen) {
        if (isOpen) this.reset();
      },
      // Any change to a tick or a name clears the refusal (system_3 #12298
      // ruling 4).
      rowState: {
        deep: true,
        handler() {
          if (!this.saving) this.error = '';
        },
      },
      // A refetch can land while the dialog is open: a client saved just
      // before it opened refreshes the page's clients, and with them this
      // list. Rows still listed keep what was ticked and typed (system_3
      // #11671); new rows start from their defaults.
      candidates() {
        this.reset(this.open);
      },
    },
    created() {
      this.reset();
    },
    methods: {
      reset(keepTyped = false) {
        const rowState = {};
        const defaults = {};
        for (const row of this.candidates) {
          // A sender already in the book (by PayPal email or name) is
          // prefilled with that client's name, so the line reads "In your
          // client book."; any other with the server's tidied name (Decision 6).
          const name = row.same_client ? row.same_client.name : row.tidied_name || row.payer;
          defaults[row.key] = { checked: false, name, resolvedAsNew: false, second: false, rowAsNew: false, held: null };
          rowState[row.key] = keepTyped && this.rowState[row.key] ? this.rowState[row.key] : defaults[row.key];
        }
        this.rowState = rowState;
        if (!keepTyped) {
          this.error = '';
          this.rowErrors = {};
          this.rowOffers = {};
          this.carriedClients = [];
        }
        // The baseline is every row at its defaults, prefilled names
        // included, so a row kept as typed still counts as unsent.
        this.unsentBaseline = JSON.stringify(this.payersValue(defaults));
      },
      payersValue(state) {
        return Object.fromEntries(
          this.candidates.map((row) => {
            const s = state[row.key] || {};
            return [row.key, [!!s.checked, String(s.name || '').trim(), !!s.resolvedAsNew, !!s.second, !!s.rowAsNew]];
          }),
        );
      },
      // Esc, the scrim, the corner ✕, Cancel, and Back: each asks first when
      // a payer was ticked or a name changed (§3.166).
      onOpenChange(value) {
        if (value) return;
        this.requestClose();
      },
      closeNow() {
        this.$emit('update:open', false);
      },
      unsentValue() {
        return this.payersValue(this.rowState);
      },
      stateOf(row) {
        return this.rowState[row.key] || { checked: false, name: '', resolvedAsNew: false, second: false, rowAsNew: false, held: null };
      },
      setState(row, change) {
        const was = this.stateOf(row);
        const next = { ...was, ...change };
        // A client held after "Use" on a refused Save is the row's match
        // until its name changes (#12360 ruling 8).
        if (next.held && next.name !== next.held.name) next.held = null;
        this.rowState = { ...this.rowState, [row.key]: next };
        // A row's refusal ends at an edit of its name, or when it is unticked
        // (system_3 #12298 ruling 4).
        if ((this.rowErrors[row.key] || this.rowOffers[row.key]) && ('name' in change || change.checked === false)) {
          const { [row.key]: _gone, ...rest } = this.rowErrors;
          this.rowErrors = rest;
          const { [row.key]: _offer, ...offers } = this.rowOffers;
          this.rowOffers = offers;
        }
      },
      // "Use" on a row's line. On a refused row's client it also holds that
      // client as the match (ruling 8).
      useClient(row, client) {
        const offer = this.rowOffers[row.key];
        const held = offer && offer.id === client.id ? client : null;
        this.setState(row, { name: client.name, resolvedAsNew: false, second: false, rowAsNew: false, held });
      },
      // Ruling 6: the name of the first ticked row above this one whose Save
      // adds a new client and whose letters are this row's, spelled
      // differently (case (e)); '' when there is none, or when this row adds
      // no new client of its own.
      rowAboveOf(row) {
        const m = this.matchOf(row);
        const s = this.stateOf(row);
        if (!s.checked || this.plan.repeat[row.key]) return '';
        if (!(m.state === 'new' || (m.state === 'close' && s.resolvedAsNew))) return '';
        for (const above of this.tickedRows) {
          if (above.key === row.key) return '';
          const a = this.stateOf(above);
          const am = this.matchOf(above);
          const addsNew = am.state === 'new' || (am.state === 'close' && a.resolvedAsNew);
          if (addsNew && closeCase(a.name, s.name) === 'e') return a.name.trim();
        }
        return '';
      },
      notAClient(row) {
        return looksLikeCardPaymentOrService(row.payer);
      },
      matchOf(row) {
        const s = this.stateOf(row);
        if (s.held && s.name === s.held.name) return { state: 'same', client: s.held };
        return matchPayer(s.name, this.book);
      },
      optionsFor(typed) {
        const names = this.book.map((c) => c.name);
        return names.filter((n) => nameContains(n, typed));
      },
      totalLine(row) {
        const totals = (row.totals || []).map((t) => formatMoney(t.cents, t.currency)).join(' + ');
        return `${plural(row.payment_count, 'payment', 'payments')} · ${totals}`;
      },
      datesLine(row) {
        const first = writtenDay(row.first_paid_on);
        const last = writtenDay(row.last_paid_on);
        return first === last ? first : `${first} – ${last}`;
      },
      // An existing client gets the row's PayPal email only when its own is
      // empty; the row says so (Decision 5).
      paypalEmailNote(row) {
        const m = this.matchOf(row);
        if (!row.paypal_email || m.state !== 'same' || m.client.paypal_email) return '';
        return `Their PayPal email will be saved on ${m.client.name}.`;
      },
      // The same for an N26 payer's IBAN (system_3 #12232): an existing
      // client with none gets the row's, when the row carries one that no
      // client has yet. The server says so with booleans only, and the note
      // never shows the IBAN. A client picked by hand rather than the
      // offered one is read from the book's own list.
      ibanNote(row) {
        const m = this.matchOf(row);
        if (!row.carries_iban || m.state !== 'same') return '';
        const offered = row.same_client && row.same_client.id === m.client.id;
        const hasIban = offered ? !!row.same_client.has_iban : !!m.client.iban;
        if (hasIban) return '';
        return `Their IBAN will be saved on ${m.client.name}.`;
      },
      close(value) {
        if (this.saving || value) return;
        this.$emit('update:open', false);
      },
      async save() {
        if (this.blockedCaption || this.saving) return;
        const payers = this.tickedRows.map((row) => {
          const m = this.matchOf(row);
          if (m.state === 'same') return { payment_ids: row.payment_ids, client_id: m.client.id };
          const payer = { payment_ids: row.payment_ids, new_client_name: this.stateOf(row).name.trim() };
          // The server makes one client of rows of one new name; a row ze
          // marked as a second person says so.
          if (this.plan.repeat[row.key] === 'second') payer.second_client = true;
          return payer;
        });
        // The rows in the order they are posted: a refusal's `item` is a
        // 1-based position in this list (aspirant-server invoicing_payers.go).
        const posted = this.tickedRows.slice();
        this.saving = true;
        this.error = '';
        this.rowErrors = {};
        this.rowOffers = {};
        try {
          const result = await addPayers(payers);
          this.saving = false;
          this.$emit('saved', result);
          this.$emit('update:open', false);
        } catch (err) {
          // Every tick and name stays as ze left it (D13).
          // The add is all or nothing on the server (system_3 #12300 review
          // point 3: the second sentence only where nothing was written).
          const d = errorOf(err);
          this.saving = false;
          // A row refused because its client exists offers that client at
          // its "Client name" (system_3 #12360 ruling 8). One row per Save.
          const refusedRow = d.code === 'client_exists' && d.client && d.row >= 0 ? posted[d.row] : null;
          if (refusedRow && this.stateOf(refusedRow).checked) {
            this.carriedClients = [...this.carriedClients.filter((c) => c.id !== d.client.id), d.client];
            this.rowErrors = { [refusedRow.key]: `${d.client.name} is already in your client book.` };
            this.rowOffers = { [refusedRow.key]: d.client };
            focusAfterRefusal(this, `name-${refusedRow.key}`);
            return;
          }
          const text = `Nothing was saved. ${refusalOf(d, { form: 'payers' }).text}`;
          // A refusal of one row's name is said at that row's "Client name",
          // with focus there (system_3 #13288 ruling 2); any other above the
          // buttons, as before (#12298 ruling 2).
          const row = d.field === 'new_client_name' && d.item >= 1 ? posted[d.item - 1] : null;
          if (row && this.stateOf(row).checked) {
            this.rowErrors = { [row.key]: text };
            focusAfterRefusal(this, `name-${row.key}`);
          } else {
            this.error = text;
            focusAfterRefusal(this, 'saveButton');
          }
        }
      },
    },
  };
</script>

<style scoped>
  .payers {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }

  .payers__lead {
    margin: 0;
  }

  .payer-rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  .payer-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-lg);
  }

  .payer-row__body {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    min-width: 0;
    flex: 1;
  }

  .payer-row__top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .payer-row__payer {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .payer-row__total {
    font-variant-numeric: tabular-nums;
  }

  .payer-row__muted,
  .payers__muted {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .payer-row__name {
    margin-top: var(--space-xs);
  }

  .payer-row__error {
    margin: var(--space-2xs) 0 0;
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .nowrap {
    white-space: nowrap;
  }


  .payers-footer {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    width: 100%;
  }

  .payers-footer__note {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
    text-align: right;
  }

  @media (max-width: 640px) {
    .payers-footer__note {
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
    .payer-row > :deep(.checkbox) {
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
</style>
