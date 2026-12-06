<template>
  <SuggestField
    :model-value="modelValue"
    :label="label"
    :aria-label="ariaLabel"
    :placeholder="placeholder"
    :options="matches"
    test-id="line-desc"
    v-bind="$attrs"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <AspButton
      v-if="action"
      variant="ghost"
      size="sm"
      class="line-desc__action"
      :aria-label="action.aria"
      :data-test="action.test"
      @click="action.run"
    >
      {{ action.label }}
    </AspButton>
  </SuggestField>
</template>

<script>
  import { ref } from 'vue';
  import { AspButton } from '@aspirant/design-system';
  import SuggestField from './SuggestField.vue';
  import { allCategories, isDefault, isSaved, removeCategory, saveCategory, storageAvailable } from './lineCategories.js';

  // Bumped on every save or remove so every field on the page (several draft
  // lines, the Enter payment by hand dialog) re-reads the same list.
  const version = ref(0);

  export default {
    name: 'LineDescriptionInput',
    components: { AspButton, SuggestField },
    inheritAttrs: false,
    props: {
      modelValue: { type: String, default: '' },
      label: { type: String, default: '' },
      ariaLabel: { type: String, default: '' },
      // The field has no mark at rest that it offers choices, so the
      // placeholder says it (design_agent on #9928, D12).
      placeholder: { type: String, default: 'Choose or type, e.g. Tattoo' },
    },
    emits: ['update:modelValue'],
    data() {
      return { canStore: storageAvailable() };
    },
    computed: {
      categories() {
        void version.value;
        return allCategories();
      },
      // Every entry when the field is empty; otherwise the ones containing the
      // text, ignoring case. Nothing matching closes the list: free text is the
      // normal case, so there is no "no matches" row. The combobox behaviour
      // (open/close, keyboard nav, positioning) lives in SuggestField
      // (§3.47 extract, don't copy); this is only what the field suggests.
      matches() {
        const q = (this.modelValue || '').trim().toLowerCase();
        return q ? this.categories.filter((c) => c.toLowerCase().includes(q)) : this.categories;
      },
      // One small action under the field: save a new text as a suggestion on
      // this device, or remove one ze saved. The defaults are never
      // removable. The device list is called suggestions so it is not taken
      // for zir expense categories, which live in zir account (§3.161
      // Decision 6, system_3 #11580); what is stored is unchanged. Stays
      // here, not in SuggestField, because it is this field's own capability
      // (§3.142 Decision 2: "the category Save and Remove stay in
      // LineDescriptionInput.vue").
      action() {
        void version.value;
        const text = (this.modelValue || '').trim();
        if (!text || !this.canStore || isDefault(text)) return null;
        if (isSaved(text)) {
          return { label: 'Remove from this device’s suggestions', aria: `Remove “${text}” from this device’s suggestions`, test: 'line-desc-remove', run: () => this.change(removeCategory, text) };
        }
        return { label: 'Save as a suggestion on this device', aria: `Save “${text}” as a suggestion on this device`, test: 'line-desc-save', run: () => this.change(saveCategory, text) };
      },
    },
    methods: {
      change(fn, text) {
        fn(text);
        version.value += 1;
      },
    },
  };
</script>

<style scoped>
  /* A tap inside Description's drawn control must never reach this toggle,
     which writes the device's suggestion list (system_3 #13562, design
     c85472, c85498 and c85515, on c84997). With SuggestField's own
     --space-2xs gap, the margin-top puts the toggle --space-md below the
     control: past the 32 DIP area Chromium's tap adjustment searches, if it
     is centred on the tap. The margin-bottom keeps --space-md or more to the
     next field or line, so the toggle sits with its own Description. */
  .line-desc__action {
    align-self: flex-start;
    margin-top: calc(var(--space-md) - var(--space-2xs));
    margin-bottom: var(--space-xs);
  }
</style>
