<template>
  <!-- A PDF download's format and size, directly above the button they shape
       (system_3 #13293, design ack c83384 1). App composition, not a DS
       component (§3.32). Size is drawn only for a format that has one. -->
  <div class="export-format" :data-test="test">
    <div class="export-format__field export-format__field--format">
      <AspSelect :model-value="modelValue.format" :options="formatOptions" label="Format" :data-test="`${test}-format`" @update:model-value="set('format', $event)" />
    </div>
    <div v-if="sized" class="export-format__field export-format__field--size">
      <AspSelect :model-value="modelValue.size" :options="sizeOptions" label="Size" :data-test="`${test}-size`" @update:model-value="set('size', $event)" />
    </div>
  </div>
</template>

<script>
  import { AspSelect } from '@aspirant/design-system';
  import { FORMATS, SIZES, hasSize, rememberChoice } from './exportFormat.js';

  export default {
    name: 'ExportFormat',
    components: { AspSelect },
    props: {
      // { format, size }, as exportFormat.js names them.
      modelValue: { type: Object, required: true },
      // The surface the choice is remembered for: 'book', 'invoices', 'editor'.
      surface: { type: String, required: true },
      test: { type: String, default: 'export-format' },
    },
    emits: ['update:modelValue'],
    computed: {
      formatOptions: () => FORMATS.map((f) => ({ value: f.value, label: f.label })),
      sizeOptions: () => SIZES.map((s) => ({ value: s.value, label: s.label })),
      sized() {
        return hasSize(this.modelValue.format);
      },
    },
    methods: {
      set(key, value) {
        const next = { ...this.modelValue, [key]: value };
        rememberChoice(this.surface, next);
        this.$emit('update:modelValue', next);
      },
    },
  };
</script>

<style scoped>
  .export-format {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--space-xs) var(--space-sm);
  }

  .export-format {
    margin-bottom: var(--space-xs);
  }

  /* As wide as the longest option, whatever is chosen, as the Book's "Paid
     in" is: the option's text plus the trigger's padding and caret (the
     house face is monospaced, so `ch` is exact). */
  .export-format__field--format :deep(.select__trigger) {
    min-width: calc(9ch + 3.5rem);
  }

  .export-format__field--size :deep(.select__trigger) {
    min-width: calc(6ch + 3.5rem);
  }

  /* A phone: the two share the row's width, as the Book's "Paid in" takes
     the whole width there, and wrap when they cannot. */
  @media (max-width: 640px) {
    .export-format__field {
      flex: 1 1 8rem;
    }

    .export-format__field :deep(.select) {
      display: flex;
      width: 100%;
    }

    .export-format__field :deep(.select__trigger) {
      min-width: 0;
    }
  }
</style>
