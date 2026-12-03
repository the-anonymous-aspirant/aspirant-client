<template>
  <!-- The line an act leaves in its row's place (system_3 #12301): status,
       never an error (ruling 7). It takes focus itself (review point 1);
       "Restore", when there is one, is the next Tab stop, where the row's
       door was (ruling 1). -->
  <div class="row-line" role="status" tabindex="-1" data-test="row-line" :data-line-key="lineKey">
    <!-- A signed amount is one piece: "-" never ends a line with the
         amount starting the next (design c83261). -->
    <span class="row-line__text" data-test="row-line-text"
      ><template v-for="(part, i) in parts" :key="i"
        ><span v-if="part.amount" class="row-line__amount" data-test="row-line-amount">{{ part.text }}</span
        ><template v-else>{{ part.text }}</template></template
      ></span
    >
    <AspButton
      v-if="restorable"
      variant="secondary"
      size="sm"
      class="row-line__restore"
      :loading="busy"
      :disabled="busy"
      :aria-label="restoreName || 'Restore'"
      data-test="row-line-restore"
      @click="$emit('restore')"
    >
      Restore
    </AspButton>
  </div>
</template>

<script>
  import { AspButton } from '@aspirant/design-system';

  export default {
    name: 'RowLine',
    components: { AspButton },
    props: {
      text: { type: String, required: true },
      // The signed amount as it appears in `text`, when it carries one.
      amount: { type: String, default: '' },
      lineKey: { type: String, required: true },
      restorable: { type: Boolean, default: false },
      restoreName: { type: String, default: '' },
      busy: { type: Boolean, default: false },
    },
    emits: ['restore'],
    computed: {
      parts() {
        const at = this.amount ? this.text.lastIndexOf(this.amount) : -1;
        if (at < 0) return [{ text: this.text }];
        return [
          { text: this.text.slice(0, at) },
          { text: this.amount, amount: true },
          { text: this.text.slice(at + this.amount.length) },
        ].filter((p) => p.text);
      },
    },
  };
</script>

<style scoped>
  /* Text left, the button right; the text wraps before it clips, and the
     button never leaves the line (ruling 8, §3.122 P3). The list's muted ink
     in both themes. */
  .row-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-sm);
    min-height: 2.75rem;
    color: var(--text-muted);
    overflow-wrap: anywhere;
  }

  /* It takes focus by script, so it shows the ring whenever it holds it.
     The line has no inline padding, so its text and Restore end on the row's
     own edges (Restore on Edit's, design c83261 point 3). The ring keeps its
     distance from both by its offset, drawn into the cell's or the card's own
     padding. */
  .row-line:focus {
    outline: var(--focus-ring-width, 2px) solid var(--focus-ring-color, var(--brand-primary));
    outline-offset: var(--space-2xs);
    border-radius: var(--radius-sm);
  }

  .row-line__text {
    min-width: 0;
  }

  .row-line__restore {
    flex: none;
  }

  .row-line__amount {
    white-space: nowrap;
  }

  /* The 44px touch target below 640px (ruling 8). Scoped under the line, so
     it outranks the design system's own small-button minimum (24px), which
     ties with a single class and loads after it. */
  @media (max-width: 640px) {
    .row-line .row-line__restore {
      min-height: 44px;
    }
  }
</style>
