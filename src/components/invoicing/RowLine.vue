<template>
  <!-- The line an act leaves in its row's place (system_3 #12301): status,
       never an error (ruling 7). It takes focus itself (review point 1);
       "Restore", when there is one, is the next Tab stop, where the row's
       door was (ruling 1). -->
  <div class="row-line" role="status" tabindex="-1" data-test="row-line" :data-line-key="lineKey">
    <span class="row-line__text" data-test="row-line-text">{{ text }}</span>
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
      lineKey: { type: String, required: true },
      restorable: { type: Boolean, default: false },
      restoreName: { type: String, default: '' },
      busy: { type: Boolean, default: false },
    },
    emits: ['restore'],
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

  /* It takes focus by script, so it shows the ring whenever it holds it. */
  .row-line:focus {
    outline: none;
    box-shadow: var(--shadow-focus);
    border-radius: var(--radius-sm);
  }

  .row-line__text {
    min-width: 0;
  }

  .row-line__restore {
    flex: none;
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
