<template>
  <!-- §3.142 Decision 3: before saving, say what the save will do with the
       name. Shared by the hand-entry dialog and the payers dialog (§3.47). -->
  <p v-if="line" class="payer-line" :data-test="`${testPrefix}-line`">{{ line }}</p>
  <!-- system_3 #12319: a later row of a name a row above adds can still be
       a second person, without changing the name the invoice prints. -->
  <div v-if="repeat === 'joined'" class="payer-choices" :data-test="`${testPrefix}-choices`">
    <AspButton variant="ghost" size="sm" :data-test="`${testPrefix}-add-second`" @click="$emit('add-second')">
      Add as a second {{ name.trim() }}
    </AspButton>
  </div>
  <!-- system_3 #12360 ruling 8: a Save refused because the client exists
       offers that client, and only it. The refusal itself is the line, said
       by the surface at its field; nothing else is drawn here. -->
  <div v-else-if="refused" class="payer-choices" :data-test="`${testPrefix}-choices`">
    <AspButton variant="ghost" size="sm" :data-test="`${testPrefix}-use-${refused.id}`" @click="$emit('use', refused)">
      Use {{ labelFor(refused) }}
    </AspButton>
  </div>
  <!-- The question (#12360 ruling 5, as system_3 #12393 ruling 4 amends
       it): one button per client, at most three, in the book's order, and no
       "Add … as a new client": the name is one of these clients. A fourth is
       picked from the list. A button carries a fact only when its client is a
       namesake (M27). -->
  <template v-else-if="choosingOne">
    <div class="payer-choices" :data-test="`${testPrefix}-choices`">
      <AspButton
        v-for="c in questionClients"
        :key="c.id"
        variant="ghost"
        size="sm"
        :data-test="`${testPrefix}-use-${c.id}`"
        @click="$emit('use', c)"
      >
        Use {{ labelFor(c) }}
      </AspButton>
    </div>
    <!-- The way out (M12): without it, a payment from a third person of
         that name could be saved only by pressing a wrong client. A line of
         text, not a button; it wraps as the question's line does (N14). -->
    <p class="payer-line" :data-test="`${testPrefix}-way-out`">If this is someone else, add them on Clients first.</p>
  </template>
  <div v-else-if="choosing" class="payer-choices" :data-test="`${testPrefix}-choices`">
    <AspButton
      v-for="c in match.candidates"
      :key="c.id"
      variant="ghost"
      size="sm"
      :data-test="`${testPrefix}-use-${c.id}`"
      @click="$emit('use', c)"
    >
      Use {{ labelFor(c) }}
    </AspButton>
    <AspButton variant="ghost" size="sm" :data-test="`${testPrefix}-add-new`" @click="$emit('add-new')">
      Add “{{ name.trim() }}” as a new client
    </AspButton>
  </div>
  <!-- Ruling 6: in "Add payers", a new name whose letters are a ticked new
       row's above it, asked after the book's question. -->
  <div v-else-if="askingRow" class="payer-choices" :data-test="`${testPrefix}-choices`">
    <AspButton variant="ghost" size="sm" :data-test="`${testPrefix}-use-row`" @click="$emit('use-row')">
      Use {{ rowAbove }}
    </AspButton>
    <AspButton variant="ghost" size="sm" :data-test="`${testPrefix}-add-new-row`" @click="$emit('add-new-row')">
      Add “{{ name.trim() }}” as a new client
    </AspButton>
  </div>
</template>

<script>
  import { AspButton } from '@aspirant/design-system';
  import { labelOf } from './clientLabels.js';
  import { QUESTION_BUTTONS } from './payerMatch.js';

  export default {
    name: 'PayerBookLine',
    components: { AspButton },
    props: {
      // matchPayer()'s result for `name` against the book (payerMatch.js).
      match: { type: Object, required: true },
      name: { type: String, default: '' },
      // The new-name line names the surface's own save act.
      newLine: { type: String, default: 'Not in your client book yet: Save adds it.' },
      testPrefix: { type: String, default: 'payer' },
      // "Add “…” as a new client" was chosen for a close name: the choice is
      // shown as made and its buttons go, as after "Use" (system_3 #12319,
      // ruling 5). Typing in the field opens it again (the parent resets it).
      asNew: { type: Boolean, default: false },
      // In "Add payers": 'joined' when an earlier ticked row adds the same new
      // name, so one client is added for both; 'second' when ze chose "Add as
      // a second …" on such a row. '' otherwise.
      repeat: { type: String, default: '' },
      // A joined row whose PayPal email differs from the one the client keeps.
      keepsFirstEmail: { type: Boolean, default: false },
      // The client a refused Save named ({ id, name }), offered alone
      // (system_3 #12360 ruling 8); null otherwise.
      refused: { type: Object, default: null },
      // In "Add payers": the name of the first ticked new row above whose
      // letters are this name's (ruling 6), or ''. Asked once the book's own
      // question is answered; `rowAsNew` is its "Add … as a new client".
      rowAbove: { type: String, default: '' },
      rowAsNew: { type: Boolean, default: false },
      // The book's labels (clientLabels.js, system_3 #12393 ruling 1): a
      // namesake is written with its second fact. Without them a client is
      // written by its name.
      labels: { type: Map, default: null },
    },
    emits: ['use', 'add-new', 'add-second', 'use-row', 'add-new-row'],
    computed: {
      questionClients() {
        return (this.match.candidates || []).slice(0, QUESTION_BUTTONS);
      },
      choosing() {
        return this.match.state === 'close' && !this.asNew && !this.repeat;
      },
      choosingOne() {
        return this.match.state === 'several' && !this.repeat;
      },
      // The row's question: the book's comes first (ruling 6).
      askingRow() {
        const settled = this.match.state === 'new' || (this.match.state === 'close' && this.asNew);
        return !!this.rowAbove && !this.rowAsNew && !this.repeat && settled;
      },
      line() {
        if (this.refused) return '';
        if (this.askingRow) return 'Close to a row above:';
        if (this.repeat === 'joined') {
          const line = 'Same name as a payer above: one client is added for all of them.';
          return this.keepsFirstEmail ? `${line} The client keeps the first payer's PayPal email.` : line;
        }
        if (this.repeat === 'second') return `Save adds a second “${this.name.trim()}”.`;
        if (this.match.state === 'close' && this.asNew) return `Save adds “${this.name.trim()}” as a new client.`;
        if (this.match.state === 'new' && this.rowAbove && this.rowAsNew) return `Save adds “${this.name.trim()}” as a new client.`;
        switch (this.match.state) {
          case 'several':
            return 'This name fits more than one client in your book:';
          case 'same':
            // A held client is named whenever the text fits more than one
            // client (#12393 ruling 5, M8, N16): the text cannot say which.
            return this.match.held && this.match.fitsSeveral ? `In your client book: ${this.labelFor(this.match.client)}.` : 'In your client book.';
          case 'new':
            return this.newLine;
          case 'close':
            return 'Close to a client in your book:';
          default:
            return '';
        }
      },
    },
    methods: {
      labelFor(client) {
        return labelOf(client, this.labels);
      },
    },
  };
</script>

<style scoped>
  .payer-line {
    margin: var(--space-2xs) 0 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .payer-choices {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2xs);
    margin-top: var(--space-2xs);
  }

  /* A button here prints a name, so it cannot always be as wide as its label
     (system_3 #12391, amending §3.115): it is never wider than the space it
     stands in, and its label wraps, left-aligned like the list of choices it
     is. A word breaks only when it is wider than the line. A label that fits
     stays one line, 27px high with the 1.25 line height (24px before).
     AspButton's root takes this file's scope id, so `> .btn` reaches it; its
     label is inside the component, hence :deep. */
  .payer-choices > .btn {
    max-width: 100%;
    white-space: normal;
    line-height: 1.25;
    text-align: left;
    justify-content: flex-start;
  }

  .payer-choices :deep(.btn__label) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
