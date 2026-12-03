<template>
  <!-- Starting a hunt asks when it ends (system_3 #11313, design ack on that
       task). The server's own default end lies in the past, so a start
       without a time opened a hunt that was already over. One form for the
       start between hunts and for a reset: no default time, a time after
       now, checked again at the press, and in the admin's own time zone. -->
  <!-- novalidate: the input's `min` would otherwise stop the press with the
       browser's own bubble, and the page's line would never show. -->
  <form class="hunt-end-form" :class="{ 'hunt-end-form--card': onCard }" :data-test="testId" novalidate @submit.prevent="submit">
    <!-- Between hunts the page's own line leads the admin's form ("No hunt is
         running. Start one:", system_3 #12881), so that path passes no heading. -->
    <h3 v-if="heading" class="hunt-end-form__heading">{{ heading }}</h3>
    <p v-if="warning" class="hunt-end-form__warning" data-test="hunt-end-warning">{{ warning }}</p>
    <!-- The design system's date field (§3.184, system_3 #12811). The zone is
         in its label, so it shows in every state and is read with the field
         (design ack c82300); the hint stays empty. "After now", a check that
         stops the press, is its error (Decision 4). -->
    <AspDateInput type="datetime-local"
      v-model="endsAt"
      :label="endsAtLabel"
      :error="refusal"
      :surface="onCard ? 'card' : 'auto'"
      :min="minValue"
      data-test="hunt-ends-at"
    />
    <div class="hunt-end-form__actions">
      <AspButton v-if="cancellable" type="button" variant="secondary" :disabled="busy" data-test="hunt-end-cancel" @click="$emit('cancel')">Cancel</AspButton>
      <AspButton type="submit" :variant="variant" :loading="busy" :disabled="!endsAt" data-test="hunt-end-submit">{{ buttonLabel }}</AspButton>
    </div>
    <p v-if="!endsAt" class="hunt-end-form__note" data-test="hunt-ends-needed">Choose when the hunt ends.</p>
    <p v-if="failure" class="hunt-end-form__error" role="alert" data-test="hunt-end-failure">{{ failure }}</p>
  </form>
</template>

<script>
  import { AspButton, AspDateInput } from '@aspirant/design-system';

  const pad = (n) => String(n).padStart(2, '0');

  // "YYYY-MM-DDTHH:MM" in local time, the shape a datetime-local input uses.
  export function localInputValue(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  // The input's local value as RFC 3339 with the browser's offset for that
  // moment, e.g. "2026-11-22T18:00:00+01:00".
  export function lockAtFrom(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    const abs = Math.abs(offset);
    return `${value.length === 16 ? `${value}:00` : value}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  }

  export default {
    name: 'HuntEndForm',
    components: { AspButton, AspDateInput },
    props: {
      heading: { type: String, default: '' },
      buttonLabel: { type: String, required: true },
      variant: { type: String, default: 'primary' },
      warning: { type: String, default: '' },
      cancellable: { type: Boolean, default: false },
      busy: { type: Boolean, default: false },
      // A refusal from the server, said under the button (not only in a
      // toast that leaves after three seconds).
      failure: { type: String, default: '' },
      testId: { type: String, default: 'hunt-end-form' },
      // Inside a dark card (the game's Admin panel): on-dark inks, and a
      // narrow column, so the buttons stack full width.
      onCard: { type: Boolean, default: false },
    },
    emits: ['submit', 'cancel'],
    data() {
      return {
        endsAt: '',
        refusal: '',
        minValue: localInputValue(new Date()),
      };
    },
    computed: {
      zone() {
        try {
          return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        } catch {
          return '';
        }
      },
      endsAtLabel() {
        return this.zone ? `Ends at (${this.zone} time)` : 'Ends at (your browser\'s time zone)';
      },
    },
    watch: {
      endsAt() {
        this.refusal = '';
      },
    },
    methods: {
      submit() {
        if (!this.endsAt || this.busy) return;
        // Checked at the press: the time can pass while the form is open.
        const chosen = new Date(this.endsAt);
        if (Number.isNaN(chosen.getTime()) || chosen.getTime() <= Date.now()) {
          this.refusal = 'Choose a time after now.';
          this.minValue = localInputValue(new Date());
          return;
        }
        this.$emit('submit', lockAtFrom(this.endsAt));
      },
    },
  };
</script>

<style scoped>
  /* One start-aligned column under the heading: the field, its line, the
     buttons and the form's own lines read on one edge (design ack c82269 on
     system_3 #12811, §3.114). The view around it centres its text; that
     stops here. Only the heading, the card's title, stays centred. */
  .hunt-end-form {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    max-width: 22rem;
    text-align: start;
  }

  .hunt-end-form__heading {
    margin: 0;
    text-align: center;
  }

  .hunt-end-form__warning,
  .hunt-end-form__note,
  .hunt-end-form__error {
    margin: 0;
  }

  .hunt-end-form__note {
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .hunt-end-form__error {
    color: var(--feedback-error-text);
  }

  .hunt-end-form__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }

  /* In the dark Admin card. The view's own card rules are scoped to it and
     do not reach in here. */
  .hunt-end-form--card {
    color: var(--text-on-dark);
  }

  .hunt-end-form--card .hunt-end-form__heading {
    color: var(--text-heading-card);
    font-size: var(--text-base);
  }

  .hunt-end-form--card .hunt-end-form__note {
    color: var(--text-on-dark);
  }

  .hunt-end-form--card .hunt-end-form__error {
    color: var(--feedback-error-text-on-dark);
  }

  .hunt-end-form--card .hunt-end-form__actions {
    flex-direction: column-reverse;
  }

  .hunt-end-form--card .hunt-end-form__actions :deep(button) {
    width: 100%;
    white-space: normal;
  }
</style>
