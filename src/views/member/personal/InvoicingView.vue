<template>
  <!-- Intended user: Flower (login vinoly), freelance invoices — system_3 #8367, #8633 -->
  <div class="invoicing-view page">
    <header class="page-head">
      <ApplicationHeader title="Invoices" back-to="/member" back-label="Member" />
      <!-- Whoever signs in reads their own book: every read is the signed-in
           user's (aspirant-server handlers/invoicing.go). An administrator
           who is not the app's owner is told so, at first use and after,
           so nobody fills a second book thinking it is the owner's
           (system_3 #12296 ruling 2, as its review amends it). -->
      <p v-if="notOwnersBook" class="not-owner" data-test="invoicing-not-owner">
        This is your own book, separate from every other account's. You cannot see another account's invoices here.
      </p>
      <!-- First use only (system_3 #11019-A1, UX walk AM2; Design ack c69874
           item 4): once anything is recorded ze knows what the app is for,
           and on a phone these three lines held the first transaction down.
           `firstUse` is true only when every read answered and found nothing,
           so a loading or failed read never claims an empty book. -->
      <p v-if="firstUse" class="page-subtitle" data-test="invoicing-intro">
        Record money in and out from PayPal, N26 or by hand, mark what was for your work, and issue invoices for it.
      </p>
    </header>

    <!-- The shared refusal, in words that promise nothing: one heading and
         no second line (system_3 #12296 ruling 1, design ack c83088; `null`
         is ReadState's "no second line"). The
         shared default, "Only its owner and an administrator can open it.",
         promised an administrator the owner's book, and an administrator
         gets their own. -->
    <ReadState
      v-if="forbidden"
      state="refused"
      heading="The Invoices app is not available to your account"
      :message="null"
      data-test="invoicing-forbidden"
    />

    <!-- The first load only (system_3 #12316 ruling 4): a refresh that fails
         keeps the page and says so in the line above the tabs. -->
    <ReadState
      v-else-if="loading || loadError"
      :state="loading ? 'loading' : 'failed'"
      heading="The invoices could not be loaded"
      message="We could not reach the server. This is usually temporary."
      loading-label="Loading"
      retry-label="Try again"
      skeleton="row"
      :rows="4"
      :columns="3"
      @retry="firstLoad"
    />

    <template v-else>
      <!-- Who issues the invoices (§3.157 Decision 3, as system_3 #12276
           amends it: S2, the loudest thing on a page answers its question).
           While the profile holds everything issuing needs (a name, an
           address and a Steuernummer, as invoicing_issue.go checks it), the
           Issuer is one muted line under the title: it needs nothing from
           zir. Only while something is missing does it take the dark card,
           which says what. In both the name is text and the bordered "Edit"
           is the one control, the door to the profile editor (#12276 review
           point 1: one door form in every state). Its accessible name stays
           c69874's "Edit profile: {name}", plus what is missing. -->
      <p v-if="profileComplete" class="issuer-quiet" data-test="profile-line">
        <span class="issuer-quiet__text">Invoices are issued as <span class="issuer-quiet__name" data-test="profile-name">{{ profile.full_name }}</span></span>
        <!-- From 1 January in Berlin, while the prefix is an earlier year
             (system_3 #12306 ruling 2): muted, with this line's "Edit" as
             the way to change it. -->
        <span v-if="issuerYearLine" class="issuer-quiet__text" data-test="issuer-year-line">{{ issuerYearLine }}</span>
        <AspButton variant="secondary" size="sm" class="issuer-edit" data-test="profile-edit" :aria-label="issuerLabel" @click="profileOpen = true">Edit</AspButton>
      </p>
      <!-- padding md, not sm: the card's text stays on the cards' shared
           gutter, card edge + 2px border + 16px (§3.114 one gutter per
           nesting level). -->
      <AspCard v-else class="profile-card" padding="md" data-test="profile-card">
        <div class="issuer-line">
          <span class="issuer-line__items">
            <!-- The name wraps and is never clipped. The name and the badge
                 are joined by a dot that neither starts nor ends a line: on
                 two lines they have none between them (UX walk AM9, system_3
                 #11027; #12287 ruling 10). -->
            <span class="issuer-line__pair dot-join"><span class="dot-join__line"><span class="issuer-line__name"><span v-if="!profileSaved" class="muted" data-test="profile-unsaved">No profile yet. Add who issues your invoices</span><span v-else-if="profile.full_name" data-test="profile-name">{{ profile.full_name }}</span><span v-else class="muted" data-test="profile-name">No name yet</span></span><span
              ><span class="dot-join__sep muted" aria-hidden="true"> · </span><AspBadge status="caution" tip="" data-test="profile-missing">{{ missingLine }}</AspBadge></span
            ></span></span>
            <span v-if="issuerYearLine" class="muted" data-test="issuer-year-line">{{ issuerYearLine }}</span>
          </span>
          <AspButton variant="secondary" size="sm" class="issuer-edit" data-test="profile-edit" :aria-label="issuerLabel" @click="profileOpen = true">Edit</AspButton>
        </div>
      </AspCard>

      <!-- A refresh that failed (system_3 #12316 ruling 2, as its review's
           points 1 and 2 amend it): said at once and above the tabs, so on
           every tab. "Refreshing…" while the app tries once more by itself;
           then the failure with "Try again". What the page holds stays. -->
      <p v-if="refresh" class="refresh-line" role="status" data-test="invoicing-refresh-line">
        <template v-if="refresh === 'retrying'">Refreshing…</template>
        <template v-else>
          <span data-test="invoicing-refresh-failed">The last refresh failed, so this page may be out of date.</span>
          {{ ' ' }}<AspButton variant="secondary" size="sm" data-test="invoicing-refresh-retry" @click="retryRefresh">Try again</AspButton>
        </template>
      </p>

      <AspSegmented v-model="tab" :options="tabs" as="tabs" aria-label="Invoices sections" class="tabs" />

      <ClientsPanel v-if="tab === 'clients'" :clients="clients" @changed="fetchAll" />
      <InvoicesPanel
        v-else-if="tab === 'invoices'"
        :refresh-key="refreshKey"
        :clients="clients"
        :payments="payments"
        :refund-rows="paypalRows"
        :refund-rows-read="paypalRowsRead"
        :generating="generating && reviewOrigin === 'invoices'"
        :generate-error="reviewOrigin === 'invoices' ? generateError : ''"
        :review-summary="reviewOrigin === 'invoices' ? reviewSummary : ''"
        :deleted-draft="deletedDraft"
        @open="openInvoice"
        @generate="generate({ month: $event })"
        @status-seen="reviewSummary = ''"
      />
      <BookPanel
        v-else-if="tab === 'book'"
        :payments="payments"
        :expenses="expenses"
        :clients="clients"
        :book="paypalRowsRead === 'pending' ? null : book"
        :book-error="bookError"
        :expenses-unread="expensesUnread"
        :refund-rows="paypalRows"
        :refund-rows-unread="paypalRowsRead === 'never'"
        :stale="refresh !== ''"
        @retry="retryRefresh"
        @saved="applySaved"
        @changed="fetchAll"
        @book-changed="book = $event"
        @review-uncategorised="reviewUncategorised"
      />
      <!-- Transactions is the Payments panel in its place (§3.143 Decision 1,
           system_3 #10555): where money is recorded, checked and corrected. -->
      <PaymentsPanel
        v-else
        :payments="payments"
        :expenses="expenses"
        :clients="clients"
        :book-selection="book && book.selection"
        :book-presets="book ? book.presets : []"
        :initial-filter="transactionsFilter"
        :generating="generating && reviewOrigin === 'transactions'"
        :generate-error="reviewOrigin === 'transactions' ? generateError : ''"
        :review-summary="reviewOrigin === 'transactions' ? reviewSummary : ''"
        :invoice-open="editorOpen"
        :expenses-unread="expensesUnread"
        :refund-rows="paypalRows"
        :refund-rows-read="paypalRowsRead"
        @retry="retryRefresh"
        @saved="applySaved"
        @changed="fetchAll"
        @open-invoice="openInvoice"
        @generate="generate({ paymentIds: $event })"
        @clear-generate-error="generateError = ''"
        @status-seen="reviewSummary = ''"
      />

      <InvoiceEditor
        v-model:open="editorOpen"
        :invoice-id="editorInvoiceId"
        :clients="clients"
        :refund-rows="paypalRows"
        :refund-rows-read="paypalRowsRead"
        :kleinunternehmer="profile.is_kleinunternehmer !== false"
        :next-number="nextNumberLabel"
        :year-line="issueYearLine"
        :steuernummer-missing="!profile.steuernummer"
        :stale="refresh !== ''"
        :review="review ? { index: review.index + 1, total: review.ids.length } : null"
        @changed="fetchAll"
        @reviewed="onReviewed"
        @deleted="deletedDraft = { ...$event, n: (deletedDraft ? deletedDraft.n : 0) + 1 }"
      />

      <ProfileEditor
        v-model:open="profileOpen"
        :profile="profile"
        :next-numbers="nextNumbers"
        :has-logo="hasLogo"
        @saved="onProfileSaved"
        @logo-changed="hasLogo = $event"
      />
    </template>
  </div>
</template>

<script>
  import { AspBadge, AspButton, AspCard, AspEmptyState, AspSegmented } from '@aspirant/design-system';
  import ReadState from '../../../components/ReadState.vue';
  import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
  import ClientsPanel from '../../../components/invoicing/ClientsPanel.vue';
  import PaymentsPanel from '../../../components/invoicing/PaymentsPanel.vue';
  import InvoicesPanel from '../../../components/invoicing/InvoicesPanel.vue';
  import BookPanel from '../../../components/invoicing/BookPanel.vue';
  import InvoiceEditor from '../../../components/invoicing/InvoiceEditor.vue';
  import ProfileEditor from '../../../components/invoicing/ProfileEditor.vue';
  import { issueYearSentence, issuerYearSentence, stalePrefixYear } from '../../../components/invoicing/yearPrefix.js';
  import { latestRead } from '../../../components/invoicing/latestRead.js';
  import { errorOf, generateInvoices, getBookSelection, getProfile, listClients, listExpenses, listInvoices, listPayPalRows, listPayments, listRemovedExpenses, listRemovedPayments } from '../../../components/invoicing/api.js';
  import { monthLabel, workMonth } from '../../../components/invoicing/listGroups.js';
  import { monthLeftOutLine } from '../../../components/invoicing/refundRows.js';
  import { PERSONAL_APPS } from '../apps.js';

  // The Invoices app (system_3 #8367): one person's invoicing. The server
  // gates every route to the owner + Admin
  // (aspirant-server routes.go, invoicesOwnerUsername) and enforces every
  // invoicing rule; this page shows its answers.
  export default {
    name: 'InvoicingView',
    components: {
      ApplicationHeader,
      AspBadge,
      AspButton,
      AspCard,
      AspEmptyState,
      AspSegmented,
      ReadState,
      ClientsPanel,
      PaymentsPanel,
      InvoicesPanel,
      BookPanel,
      InvoiceEditor,
      ProfileEditor,
    },
    // A dialog that picks a client can have the book read again without
    // closing (system_3 #12393 ruling 5, N15): "Paid by" after a Save
    // refused because the client exists, or one that named a client the
    // server no longer has.
    provide() {
      return { rereadClients: () => this.rereadClients() };
    },
    data() {
      return {
        // The draft "Delete draft" last removed, for the Invoices list's line
        // (system_3 #12301).
        deletedDraft: null,
        loading: true,
        loadError: false,
        // True once the first load has put the page up. From then on a read
        // that fails never takes it away (system_3 #12316 ruling 2).
        loaded: false,
        // '' | 'retrying' | 'failed': the line above the tabs (#12316).
        refresh: '',
        // 'pending' | 'ok' | 'never': whether the expenses have arrived once
        // in this visit. 'never' is a list that has not arrived, which is not
        // an empty list (#12316 ruling 1).
        expensesRead: 'pending',
        // The stored PayPal refund and reversal rows, and whether they have
        // arrived once in this visit, as for the expenses (#12350).
        paypalRows: [],
        paypalRowsRead: 'pending',
        forbidden: false,
        profile: {},
        profileSaved: false,
        // Prefix -> its next invoice number, for every prefix in use
        // (system_3 #12306).
        nextNumbers: {},
        hasLogo: false,
        clients: [],
        payments: [],
        expenses: [],
        // What the Book counts and zir presets: `{ selection, presets }`, or
        // null until read or when the read failed (§3.143 Decision 8).
        book: null,
        bookError: '',
        // Set by the Book's "Review them": Transactions opens on In plus
        // Uncategorised, once. Leaving the tab drops it.
        transactionsFilter: null,
        refreshKey: 0,
        // True only when every read answered and nothing is recorded
        // (readFirstUse); false while loading and after any failed read.
        firstUse: false,
        profileOpen: false,
        editorOpen: false,
        editorInvoiceId: null,
        // Drafts being walked one at a time (system_3 #11505, #11506):
        // `{ month, ids, index, accepted, rejected, later }`, or null. The
        // editor shows `ids[index]` and reports each outcome. `month` is ''
        // for a review started from Transactions rows.
        review: null,
        generating: false,
        generateError: '',
        // What the last review did, said until the next one on the tab that
        // started it: 'invoices' (a month) or 'transactions' (rows).
        reviewSummary: '',
        reviewOrigin: 'invoices',
        tab: 'transactions',
        tabs: [
          { value: 'transactions', label: 'Transactions' },
          { value: 'invoices', label: 'Invoices' },
          { value: 'book', label: 'Book' },
          { value: 'clients', label: 'Clients' },
        ],
      };
    },
    computed: {
      expensesUnread() {
        return this.expensesRead === 'never';
      },
      // The loaded page of someone who is not the app's owner (apps.js), read
      // from the identity Login.vue stores. Never over the refusal, the
      // loading state or a failed read: only a book that loaded is "yours".
      notOwnersBook() {
        if (this.forbidden || this.loading || this.loadError) return false;
        const owner = PERSONAL_APPS.find((app) => app.route === 'invoicing')?.owner;
        let me = '';
        try {
          me = localStorage.getItem('user_name') || '';
        } catch {
          me = '';
        }
        return Boolean(owner && me && me !== owner);
      },
      // What issuing needs and the profile lacks, in the profile editor's
      // order (#12276 review point 2; invoicing_issue.go checks the same
      // three). Empty while nothing is saved: that state has its own line.
      missingFields() {
        if (!this.profileSaved) return [];
        const p = this.profile;
        const blank = (v) => !String(v || '').trim();
        return [
          blank(p.full_name) && 'full name',
          blank(p.address) && 'address',
          blank(p.steuernummer) && 'Steuernummer',
        ].filter(Boolean);
      },
      profileComplete() {
        return this.profileSaved && this.missingFields.length === 0;
      },
      // "Missing: Steuernummer, needed to issue"; two or three are joined
      // with "and" ("Missing: address and Steuernummer, ..."). With no
      // profile saved it keeps today's "Missing: needed to issue": the line
      // before it already says what to add.
      missingLine() {
        const f = this.missingFields;
        if (!f.length) return 'Missing: needed to issue';
        const list = f.length > 1 ? `${f.slice(0, -1).join(', ')} and ${f[f.length - 1]}` : f[0];
        return `Missing: ${list}, needed to issue`;
      },
      // c69874 item 3: "Edit profile: {name}", and the blocker when present.
      issuerLabel() {
        const who = this.profileSaved ? this.profile.full_name || 'no name yet' : 'no profile yet';
        const missing = this.profileComplete ? '' : `. ${this.missingLine}`;
        return `Edit profile: ${who}${missing}`;
      },
      nextNumberLabel() {
        const n = String(this.profile.next_invoice_number || 1).padStart(3, '0');
        return this.profile.invoice_number_prefix ? `${this.profile.invoice_number_prefix}-${n}` : n;
      },
      // From 1 January in Berlin, while the prefix is an earlier year
      // (system_3 #12306 ruling 2): the sentence before issuing.
      stalePrefix() {
        return stalePrefixYear(this.profile.invoice_number_prefix);
      },
      issueYearLine() {
        return issueYearSentence(this.stalePrefix);
      },
      // The same condition on the Issuer line (system_3 #12306 ruling 2).
      issuerYearLine() {
        return issuerYearSentence(this.stalePrefix);
      },
    },
    watch: {
      tab(next) {
        if (next !== 'transactions') this.transactionsFilter = null;
      },
      // The review ends when the dialog closes, whether the last draft was
      // decided or ze closed it part way; whatever was not decided stays a
      // draft, and the line says how many.
      editorOpen(open) {
        if (!open && this.review) this.finishReview();
      },
    },
    created() {
      // One ticket for the page's reads: each first load and each refresh
      // takes one, and only the newest one's answers, failures and refresh
      // line reach the page (system_3 #13701, design ack c86964).
      this.pageRead = latestRead();
    },
    mounted() {
      this.firstLoad();
    },
    methods: {
      // c69874 item 4: nothing recorded means no transaction (removed ones
      // included), no invoice and no client, and every read answered. An
      // invoice needs a client, so no client means no invoice. The removed
      // rows are read only when everything else is empty, the one case where
      // they can decide it; any failed read means "not first use" (D2).
      async readFirstUse(expensesOk) {
        if (!expensesOk) return false;
        if (this.clients.length || this.payments.length || this.expenses.length) return false;
        try {
          const [rp, re] = await Promise.all([listRemovedPayments(), listRemovedExpenses()]);
          return !rp.some((r) => r.removed_at) && !re.some((r) => r.removed_at);
        } catch {
          return false;
        }
      },
      // Every save ends here (`@changed`). Before the page is up it is the
      // first load; after, a refresh that keeps the page (system_3 #12316).
      async fetchAll() {
        if (!this.loaded) return this.firstLoad();
        return this.refreshAll();
      },
      // The first load (ruling 4): the full-page state while nothing has
      // arrived, and its "Try again".
      // An older first load that a newer one overtook sets nothing: neither
      // its failure over a page the newer one put up, nor its success over
      // the newer one's failure (c86964 point 3).
      async firstLoad() {
        const current = this.pageRead.start();
        this.loadError = false;
        this.loading = true;
        try {
          await this.readCore(current);
        } catch (err) {
          if (!current()) return;
          if (errorOf(err).status === 403) this.forbidden = true;
          else this.loadError = true;
          this.loading = false;
          return;
        }
        if (!current()) return;
        this.loading = false;
        this.loaded = true;
        await this.readRest(current);
      },
      // A refresh (ruling 2, as review points 1 and 2 amend it): nothing on
      // the page is cleared. A failed one is said at once, "Refreshing…",
      // while the app tries once more; then the failure line with "Try
      // again". It goes with the next refresh that arrives.
      // A refresh that a newer one overtakes counts as nothing: it leaves the
      // line as it is, sets nothing on the page and makes no second try; the
      // newest refresh's outcome sets the line (c86964 points 1 and 2).
      async refreshAll() {
        const current = this.pageRead.start();
        const ok = await this.tryRefresh(current);
        if (!current()) return;
        if (ok) {
          this.refresh = '';
          return;
        }
        this.refresh = 'retrying';
        const again = await this.tryRefresh(current);
        if (current()) this.refresh = again ? '' : 'failed';
      },
      // "Try again" on the refresh line, or on a line of a read that never
      // answered. "Refreshing…" is the refresh line's first form, so it shows
      // only while the page may already be out of date; a never-answered read's
      // Try again is an ordinary refresh, which puts the line up only if a
      // read already on the page fails (design c86191).
      async retryRefresh() {
        if (!this.refresh) return this.refreshAll();
        const current = this.pageRead.start();
        this.refresh = 'retrying';
        const ok = await this.tryRefresh(current);
        if (current()) this.refresh = ok ? '' : 'failed';
      },
      // True when the page holds nothing a failed read left out of date.
      // `current` is the refresh's ticket: once it is stale, nothing is set.
      async tryRefresh(current) {
        try {
          await this.readCore(current);
        } catch (err) {
          if (current() && errorOf(err).status === 403) this.forbidden = true;
          return false;
        }
        return this.readRest(current);
      },
      // The profile, the clients and the payments, set together and only
      // when all three answered.
      // The client book alone, read again and handed down as after a save.
      // The rest of the page does not change under zir hands. A failed read
      // keeps the book the page has, and says nothing: the dialog that asked
      // goes on with that book. True when the read answered.
      async rereadClients() {
        try {
          this.clients = await listClients();
          return true;
        } catch {
          return false;
        }
      },
      async readCore(current) {
        const [p, clients, payments] = await Promise.all([getProfile(), listClients(), listPayments()]);
        if (!current()) return;
        this.profile = p.profile || {};
        this.profileSaved = !!p.saved;
        this.hasLogo = !!p.has_logo;
        this.nextNumbers = p.next_numbers || {};
        this.clients = clients;
        this.payments = payments;
        this.refreshKey += 1;
      },
      // The expenses and what the Book counts, each read on its own so one
      // failing does not stop the other. True unless a read whose earlier
      // answer is on the page failed: only then may the page be out of date.
      // A read that has never answered says so in its own place, with its
      // own "Try again" (rulings 1 and 4), not on the refresh line.
      // Each answer is used only while `current` holds (c86964 point 1).
      async readRest(current) {
        let expensesOk = true;
        let shownWentStale = false;
        try {
          const expenses = await listExpenses();
          if (!current()) return false;
          this.expenses = expenses;
          this.expensesRead = 'ok';
        } catch {
          if (!current()) return false;
          // A list that has not arrived is not an empty list (ruling 1): the
          // Book and Transactions say so. One that arrived before stays, under
          // the refresh line (ruling 5 as review point 1 amends it).
          expensesOk = false;
          if (this.expensesRead === 'ok') shownWentStale = true;
          else {
            this.expenses = [];
            this.expensesRead = 'never';
          }
        }
        const firstUse = await this.readFirstUse(expensesOk);
        if (!current()) return false;
        this.firstUse = firstUse;
        // Unread on the first load, the Book says so and counts nothing, and
        // Transactions flags no row, rather than guessing at what counts. A
        // selection read before stays through a failed refresh.
        try {
          const book = await getBookSelection();
          if (!current()) return false;
          this.book = book;
          this.bookError = '';
        } catch (err) {
          if (!current()) return false;
          if (this.book) shownWentStale = true;
          else this.bookError = `What the Book counts could not be loaded: ${errorOf(err).message}`;
        }
        // The refund and reversal rows stored from PayPal files (system_3
        // #12350, ruling 6). A 404 is a server from before them, which stores
        // none. Any other failure is a list that has not arrived, as the
        // expenses' is (#12316 ruling 1).
        try {
          const rows = await listPayPalRows();
          if (!current()) return false;
          this.paypalRows = rows;
          this.paypalRowsRead = 'ok';
        } catch (err) {
          if (!current()) return false;
          if (errorOf(err).status === 404) {
            this.paypalRows = [];
            this.paypalRowsRead = 'ok';
          } else if (this.paypalRowsRead === 'ok') shownWentStale = true;
          else {
            this.paypalRows = [];
            this.paypalRowsRead = 'never';
          }
        }
        return !shownWentStale;
      },
      // A write's own answer, shown whether or not the refresh after it
      // arrives (ruling 3, as review point 3 narrows it): a category change
      // or an edit replaces its row; a remove drops the rows it names.
      applySaved({ payments = [], expenses = [], removedPayments = [], removedExpenses = [] } = {}) {
        const merge = (list, rows, gone) => {
          const byId = new Map(rows.filter(Boolean).map((r) => [r.id, r]));
          const drop = new Set(gone);
          return list.filter((r) => !drop.has(r.id)).map((r) => (byId.has(r.id) ? { ...r, ...byId.get(r.id) } : r));
        };
        if (payments.length || removedPayments.length) this.payments = merge(this.payments, payments, removedPayments);
        if (expenses.length || removedExpenses.length) this.expenses = merge(this.expenses, expenses, removedExpenses);
      },
      reviewUncategorised() {
        this.transactionsFilter = { direction: 'in', category: 'in:uncategorised' };
        this.tab = 'transactions';
      },
      openInvoice(id) {
        this.review = null;
        this.reviewSummary = '';
        this.editorInvoiceId = id;
        this.editorOpen = true;
      },
      // "Generate invoices for {month}" (operator c70806, c70831 on #10985):
      // the server drafts one invoice for each paid-work payment of the month
      // that has none, and the review walks them in date order. Drafts an
      // earlier press left undecided come back with them, so a review ze
      // stopped half way picks up where it stopped. Nothing is issued here:
      // only Accept in the review does that, one invoice at a time.
      //
      // From Transactions (system_3 #11506, epic #11497 items 2a and 2c) the
      // same call takes payment ids, one row's or the ticked rows', and the
      // review is the same one. A payment already on a draft is not drafted
      // again: the server skips it and its draft joins the review.
      async generate({ month = '', paymentIds = null }) {
        if (this.generating) return;
        this.generating = true;
        this.reviewOrigin = month ? 'invoices' : 'transactions';
        this.generateError = '';
        this.reviewSummary = '';
        try {
          const res = await generateInvoices(month ? { month } : { payment_ids: paymentIds });
          // The queue is what the server says (design ack c70970, change 5):
          // the drafts it just made, the drafts it skipped over, and the
          // month's other drafts, read from the invoice list. Never the
          // page's own count of candidates.
          const paidOn = new Map(this.payments.map((p) => [p.id, String(p.paid_on || '')]));
          const queue = new Map();
          for (const d of res.invoices || []) queue.set(d.invoice.id, String(d.invoice.service_date_from || ''));
          for (const s of res.skipped || []) {
            if (s.invoice && s.invoice.status === 'draft' && !queue.has(s.invoice.id)) queue.set(s.invoice.id, paidOn.get(s.payment_id) || '');
          }
          if (month) {
            for (const row of await listInvoices({ status: 'draft' })) {
              // A draft that covers no payment cannot be issued, so it is
              // not reviewed, counted or summed up (system_3 #12318 ruling
              // 5). A server without the count leaves every draft in.
              if (row.payment_count === 0) continue;
              if (workMonth(row) === month && !queue.has(row.id)) queue.set(row.id, String(row.service_date_from || row.issue_date || ''));
            }
          }
          const ids = [...queue.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] - b[0])).map(([id]) => id);
          await this.fetchAll();
          if (!ids.length) {
            if (!month) this.reviewSummary = 'Nothing to review: every one of those payments already has an invoice.';
            else {
              // Left out, refunded or reversed in full (system_3 #12350
              // ruling 10): the server names them under `left_out`.
              const leftOut = (res.left_out || []).length;
              const skipped = (res.skipped || []).length;
              if (leftOut) this.reviewSummary = monthLeftOutLine(monthLabel(month), leftOut, skipped);
              else {
                this.reviewSummary = skipped
                  ? `${monthLabel(month)}: every paid-work payment already has an invoice.`
                  : `${monthLabel(month)}: no paid-work payments to invoice.`;
              }
            }
            return;
          }
          this.review = { month, ids, index: 0, accepted: 0, rejected: 0, later: 0 };
          this.editorInvoiceId = ids[0];
          this.editorOpen = true;
        } catch (err) {
          this.generateError = `The invoices could not be generated: ${errorOf(err).message}`;
        } finally {
          this.generating = false;
        }
      },
      // One draft decided (accepted, rejected or left for later): the next
      // one opens in the same dialog, and the last one closes it.
      onReviewed(outcome) {
        const r = this.review;
        if (!r) return;
        r[outcome] += 1;
        if (r.index + 1 < r.ids.length) {
          r.index += 1;
          this.editorInvoiceId = r.ids[r.index];
        } else {
          this.editorOpen = false;
        }
      },
      finishReview() {
        const r = this.review;
        this.review = null;
        const left = r.ids.length - r.accepted - r.rejected;
        const parts = [];
        if (r.accepted) parts.push(`${r.accepted} issued`);
        if (r.rejected) parts.push(`${r.rejected} rejected`);
        if (left) parts.push(`${left} left as ${left === 1 ? 'a draft' : 'drafts'}`);
        // From rows the line leads with how many invoices there were, and one
        // invoice needs no count repeated: "1 invoice: issued." (Design ack
        // c71060 answer 5).
        const n = r.ids.length;
        if (r.month) this.reviewSummary = `${monthLabel(r.month)}: ${parts.join(', ')}.`;
        else if (n === 1) this.reviewSummary = `1 invoice: ${r.accepted ? 'issued' : r.rejected ? 'rejected' : 'left as a draft'}.`;
        else this.reviewSummary = `${n} invoices: ${parts.join(', ')}.`;
      },
      onProfileSaved(profile, nextNumbers) {
        this.profile = profile;
        this.profileSaved = true;
        if (nextNumbers) this.nextNumbers = nextNumbers;
      },
    },
  };
</script>

<style>
  /* Prose keeps its own measure (system_3 #15200, design ack c99534, limit 2;
     §3.106 R4: a reading cap belongs on the content). The view widened to
     1200px for its tables; a paragraph in any tab stays at the 1100px it has
     always had, so an import summary or a refusal reads at the same line
     length as before. Unscoped and inside :where(), so its specificity is
     zero: a paragraph's own measure (the Book's 70ch counting lines, the
     design system's empty-state message) still wins, and a paragraph that is
     a row of a table's columns says so with its own `max-width: none` (the
     Book's period lines). A paragraph in a right-aligned column (.create,
     .generate) is a flex item there and keeps its right edge. */
  :where(.invoicing-view) :where(p) {
    max-width: 1100px;
  }
</style>

<style scoped>
  /* The gutter is the shell's (.page, #9501, §3.121): no padding, no 100vh,
     and the cap sits at the gutter, not centred (§3.114). One cap for every
     tab, here at the view's root, so the tab strip and each tab's table keep
     one right edge. 1200px, not 1100px (system_3 #15200, design ack c99534):
     at 1440 with the sidebar open the view then reaches the right gutter
     (1176px), and Transactions' "Who and what for" gets the 76px the fixed
     columns cannot give, so a row is two lines, not three. Nothing changes
     below a viewport of about 1364px. Prose keeps its own reading measure. */
  .invoicing-view {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    width: 100%;
    max-width: 1200px;
    margin: 0;
    color: var(--text-on-light);
  }

  /* The refresh line (system_3 #12316): body ink on the page, with its
     button, so it reads as the page's state and not as a passing note. */
  .refresh-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
    margin: 0;
  }

  /* The heading sits tight over its first-use and not-owner lines. It is
     ApplicationHeader's now (system_3 #15197, "← Member" above it), so the
     rule reaches into that component. */
  .page-head :deep(.application-header__title) {
    margin: 0 0 var(--space-2xs);
  }

  /* The phone's two-card budget (#8400, c71509 on #11019, c73520 on #11020)
     was spent before "← Member" came: its 44px target stays, but not the
     2xs under it, so two cards still end above an 844px fold (#15197). The
     link's text sits centred in its 44px box, well clear of the heading. */
  .page-head :deep(.application-header__back) {
    margin-bottom: 0;
  }

  .page-subtitle {
    color: var(--text-muted);
    margin: 0;
  }

  /* Body ink, not muted: on an administrator's visit it is the page's first
     fact (system_3 #12296). */
  .not-owner {
    margin: 0 0 var(--space-2xs);
  }

  /* AspCard's --surface-card is dark in both themes, so the card sets its own
     ink (§3.18; same fix as PappasSitups .chart-card) instead of inheriting
     the page's --text-on-light. */
  .profile-card {
    color: var(--text-on-dark);
  }

  /* The Issuer while something is missing: the name and its badge, and the
     bordered "Edit" pushed to the far end (#12276: the name is text, Edit is
     the control). The text sits on the card gutter (§3.114). */
  .issuer-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    min-height: 44px;
    font-size: var(--text-sm);
  }

  /* The Issuer while the profile is complete (#12276 ruling 1): one muted
     line under the title, no card. The text and the button wrap as two
     items, so a name too long to sit beside "Edit" puts the button on the
     next line and is never clipped. */
  .issuer-quiet {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2xs) var(--space-sm);
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
  }

  .issuer-quiet__text {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .issuer-edit {
    flex-shrink: 0;
  }

  .issuer-line__items {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2xs) var(--space-xs);
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* The name wraps and is never clipped (c69874 item 3). Its separator is
     the dot-join's, which never starts or ends a line (#12287). */
  .issuer-line__name {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* The badge sits on the name's line, centred on it, as before. */
  .issuer-line__pair {
    min-width: 0;
  }

  .issuer-line__pair > .dot-join__line {
    align-items: center;
  }

  /* The badge's words wrap inside it, at spaces only, when they are wider
     than the line, so the pair's clip never cuts them. It stays one pill.
     Here only: the design system's badge keeps nowrap everywhere else
     (#12287, design c81620). */
  .issuer-line__pair :deep(.badge) {
    max-width: 100%;
    white-space: normal;
    overflow-wrap: normal;
    line-height: 1.25;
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

  .muted {
    color: var(--text-muted);
  }

  .nowrap {
    white-space: nowrap;
  }

  /* class="tabs" lands on AspSegmented's own root, so the root is styled
     directly; four equal segments span the page edge to edge. */
  .invoicing-view .tabs {
    display: flex;
    width: 100%;
  }

  .tabs :deep(.segmented__item) {
    flex: 1;
  }

  /* On a phone the spacing above the list is tighter, so two cards end above
     the fold at 390×844, the second card's "Generate invoice" included
     (§3.157's budget; design_agent c71509 on system_3 #11019, built as
     #11576). The gate #11373 measured the second card 25px under the fold.
     These take spacing and no content: 4px between the page's blocks, and
     8px above and below the Issuer line, which stays a 44px target. 4px is
     the gap c68157 gives below the filters, so the groups stacked above the
     list are 4px apart on every tab; each draws its own edge (design_agent
     c73520 on system_3 #11020, which took 12px to 4px so the Invoice
     filter's line fits). The card's side padding stays on the shared gutter
     (§3.114). From 641px up nothing changes. */
  @media (max-width: 640px) {
    .invoicing-view {
      gap: var(--space-2xs);
    }

    /* Where the tab's first block is plain text, with no edge of its own
       (Invoices' "Work done in" label, the Book's "Counting with" sentence),
       it sits 8px under the tabs, not 4px, so it does not hang off the strip
       (design_agent c73534 on system_3 #11020). Transactions and Clients open
       on a bordered control and keep 4px; §3.157's budget is Transactions'.
       A margin, not padding, so the text still starts the panel's box (the
       Book's #11500 check). In this flex column it adds to the 4px gap. */
    .invoicing-view .invoices-panel,
    .invoicing-view .book-panel {
      margin-block-start: var(--space-2xs);
    }

    /* The door is a standalone touch control on a phone, so it takes the
       44px house target (§3.99 tier 2; #12276 ruling 3). */
    .invoicing-view .issuer-edit {
      min-height: 44px;
    }

    /* Two classes on this side: AspCard's own padding rule is scoped too, so
       at equal weight the one loaded last would win. */
    .invoicing-view .profile-card :deep(.card__body) {
      padding-block: var(--space-xs);
    }
  }
</style>
