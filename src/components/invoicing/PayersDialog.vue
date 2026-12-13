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
                @update:model-value="onRowInput(row, $event)"
                @pick="onRowPick(row, $event)"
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
                  :labels="clientLabelMap"
                  @use="(c) => useClient(row, c)"
                  @add-new="setState(row, { resolvedAsNew: true })"
                  @add-second="setState(row, { second: true })"
                  @use-row="setState(row, { name: rowAboveOf(row), resolvedAsNew: false, second: false, rowAsNew: false, held: null, touched: true })"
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
  import { clientLabels, labelOf } from './clientLabels.js';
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
    // The page's clients-only read (system_3 #12393 ruling 5, T5): after a
    // refused Save the book is read again, and the candidates are not.
    inject: { rereadClients: { default: null } },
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
      // A namesake is written by its label (system_3 #12393 rulings 1-3),
      // worked out from the book each time.
      clientLabelMap() {
        return clientLabels(this.book);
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
          // A name that fits more than one client is one of them, chosen in
          // its own row, never a new client, so it joins no row of a new name
          // (system_3 #12393 ruling 4). Rows asking of one name count once.
          if (m.state === 'several') {
            ends.add(`ask:${key}`);
            continue;
          }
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
      // A refetch can land while the dialog is open: a client saved just
      // before it opened refreshes the page's clients, and with them this
      // list. A row ze touched keeps what was typed, picked or pressed
      // (system_3 #11671); a row ze did not touch takes the new read's
      // client, or none, and keeps its tick (#12393 ruling 6, N7). New rows
      // start from their defaults.
      candidates() {
        this.reset(this.open);
      },
      // A hold ends when its client is gone or no longer fits (system_3
      // #12393 ruling 5, M7c, N4).
      book() {
        this.checkHolds();
      },
    },
    created() {
      this.reset();
    },
    methods: {
      // A row as the read gives it. A sender the server found in the book (by
      // PayPal email or name) is prefilled with that client's name and holds
      // that client: the dialog never looks it up again by its name, which
      // would take the first namesake (system_3 #12393 ruling 6). Any other
      // is prefilled with the server's tidied name (Decision 6). `held` is
      // { client, bookHad }: bookHad says the page's book held the client
      // when the hold was made, so only then does its leaving end the hold.
      defaultsOf(row) {
        const read = row.same_client || null;
        const name = read ? read.name : row.tidied_name || row.payer;
        const held = read ? { client: read, bookHad: this.clients.some((c) => c.id === read.id) } : null;
        return { checked: false, name, resolvedAsNew: false, second: false, rowAsNew: false, held, touched: false };
      },
      reset(keepTyped = false) {
        const rowState = {};
        const defaults = {};
        for (const row of this.candidates) {
          defaults[row.key] = this.defaultsOf(row);
          const was = keepTyped ? this.rowState[row.key] : null;
          if (was && was.touched) rowState[row.key] = was;
          else if (was) rowState[row.key] = { ...defaults[row.key], checked: was.checked };
          else rowState[row.key] = defaults[row.key];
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
            // A changed hold is unsent input (system_3 #12393, M18).
            const held = s.held ? s.held.client.id : 0;
            return [row.key, [!!s.checked, String(s.name || '').trim(), !!s.resolvedAsNew, !!s.second, !!s.rowAsNew, held]];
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
        return this.rowState[row.key] || { checked: false, name: '', resolvedAsNew: false, second: false, rowAsNew: false, held: null, touched: false };
      },
      // Every change ze makes to a row comes here. Any change to a tick or a
      // name clears the refusal above the buttons (system_3 #12298 ruling
      // 4); a read arriving again or a hold ending does not.
      setState(row, change) {
        const was = this.stateOf(row);
        const next = { ...was, ...change };
        this.rowState = { ...this.rowState, [row.key]: next };
        if (!this.saving) this.error = '';
        // A row's refusal ends at an edit of its name, or when it is unticked
        // (system_3 #12298 ruling 4).
        if ((this.rowErrors[row.key] || this.rowOffers[row.key]) && ('name' in change || change.checked === false)) {
          const { [row.key]: _gone, ...rest } = this.rowErrors;
          this.rowErrors = rest;
          const { [row.key]: _offer, ...offers } = this.rowOffers;
          this.rowOffers = offers;
        }
      },
      // Typing in a row's field lets go of the client (system_3 #12393
      // ruling 5). A pick comes here too, and `onRowPick` then holds its
      // client.
      onRowInput(row, value) {
        this.setState(row, { name: value, resolvedAsNew: false, second: false, rowAsNew: false, held: null, touched: true });
      },
      // A pick from the row's list holds its client; the field already reads
      // its name (SuggestField writes the entry's value).
      onRowPick(row, entry) {
        const client = this.book.find((c) => c.id === entry.key);
        if (client) this.setState(row, { held: { client, bookHad: true }, touched: true });
      },
      // "Use …" on a row's line holds that client, whichever line offered it:
      // the question, a close name, or a refused Save's client (ruling 5,
      // #12360 ruling 8).
      useClient(row, client) {
        const bookHad = this.book.some((c) => c.id === client.id);
        this.setState(row, { name: client.name, resolvedAsNew: false, second: false, rowAsNew: false, held: { client, bookHad }, touched: true });
      },
      // A hold ends when the book held its client when the hold was made and
      // no longer does (M7c, N4). A hold the read made on a client the
      // page's book does not hold yet stands (M7b); once the book has the
      // client, the hold takes the book's copy. The other ending, a text that
      // no longer fits, needs no check here: only typing changes a row's
      // text, and typing lets go.
      checkHolds() {
        let changed = false;
        const next = { ...this.rowState };
        for (const [key, s] of Object.entries(this.rowState)) {
          if (!s.held) continue;
          const now = this.book.find((c) => c.id === s.held.client.id);
          if (!now) {
            if (s.held.bookHad) {
              next[key] = { ...s, held: null };
              changed = true;
            }
          } else if (now !== s.held.client || !s.held.bookHad) {
            next[key] = { ...s, held: { client: now, bookHad: true } };
            changed = true;
          }
        }
        if (changed) this.rowState = next;
      },
      // The page reads the client book again and hands it to the dialog
      // (ruling 5, N15). Every tick and name stays as it is; if the read
      // fails, the dialog keeps the book it has.
      async rereadBook() {
        if (!this.rereadClients) return;
        try {
          await this.rereadClients();
        } catch {
          // The book the dialog has stays.
        }
        await this.$nextTick();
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
      // §3.142 Decision 4 against the book, with the row's held client as
      // step 0 (system_3 #12393 rulings 4 and 5).
      matchOf(row) {
        const s = this.stateOf(row);
        return matchPayer(s.name, this.book, s.held ? s.held.client : null);
      },
      // Each entry is a client: it shows the client's label and a pick writes
      // its name (ruling 3, M15). The list narrows by the name only.
      optionsFor(typed) {
        return this.book
          .filter((c) => nameContains(c.name, typed))
          .map((c) => ({ key: c.id, label: labelOf(c, this.clientLabelMap), value: c.name }));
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
      // empty; the row says so (Decision 5), by the client's label. The
      // client the read names is read from the read's own PayPal email (the
      // page's book can be older than the read); one picked by hand from the
      // book's list (system_3 #12393 ruling 6).
      paypalEmailNote(row) {
        const m = this.matchOf(row);
        if (!row.paypal_email || m.state !== 'same') return '';
        const offered = row.same_client && row.same_client.id === m.client.id;
        const hasEmail = offered ? !!row.same_client.paypal_email : !!m.client.paypal_email;
        if (hasEmail) return '';
        return `Their PayPal email will be saved on ${labelOf(m.client, this.clientLabelMap)}.`;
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
        return `Their IBAN will be saved on ${labelOf(m.client, this.clientLabelMap)}.`;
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
          // A row refused because its client exists (system_3 #12360 ruling
          // 8, as #12393 ruling 5 amends it). The book is read again first,
          // the clients only (T5), and the steps decide with it on the row's
          // name: one client gives the line and its one "Use …", more than
          // one the row's question, and none, a name on which the two sides
          // differ, the client the answer carried. One row per Save.
          const refusedRow = d.code === 'client_exists' && d.client && d.row >= 0 ? posted[d.row] : null;
          if (refusedRow && this.stateOf(refusedRow).checked) {
            await this.rereadBook();
            this.carriedClients = [...this.carriedClients.filter((c) => c.id !== d.client.id), d.client];
            const m = matchPayer(this.stateOf(refusedRow).name, this.book);
            if (m.state !== 'several') {
              const offered = m.state === 'same' ? m.client : d.client;
              this.rowErrors = { [refusedRow.key]: `${labelOf(offered, this.clientLabelMap)} is already in your client book.` };
              this.rowOffers = { [refusedRow.key]: offered };
            }
            focusAfterRefusal(this, `name-${refusedRow.key}`);
            return;
          }
          // Any other refusal is shown as before, once the book is read
          // again: a Save that named a client the server no longer has ends
          // the hold on it (ruling 5, M7c).
          await this.rereadBook();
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
