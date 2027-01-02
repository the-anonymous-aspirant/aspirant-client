<template>
  <!-- The console's Round panel (system_3 #15476, §3.204 Decision 3): the
       seed, one field per generator and rule parameter with the engine's own
       bounds, the solver's answer, the round's commands and its link. A value
       is committed on Enter, on leaving the field or on a stepper press, and a
       value the engine refuses stays in its field with the engine's message
       while the board keeps the last valid round (Decision 6). -->
  <section class="round-panel" aria-labelledby="round-panel-title" data-test="round-panel">
    <h2 id="round-panel-title" class="round-panel__title">Round</h2>

    <div class="round-panel__seed">
      <AspInput
        v-model="drafts.seed"
        label="Seed"
        :hint="SEED_HINT"
        :error="errors.seed"
        data-test="round-field-seed"
        @change="commitSeed"
        @keydown.enter="commitSeed"
      />
      <AspButton variant="secondary" size="sm" data-test="round-new-seed" @click="emit('new-seed')">
        New seed
      </AspButton>
    </div>

    <fieldset class="round-panel__group">
      <legend class="round-panel__legend">Board</legend>
      <AspInput
        v-for="f in boardFields"
        :key="f.name"
        v-model="drafts[f.name]"
        type="number"
        step="any"
        :label="f.label"
        :label-hint="f.name"
        :hint="f.hint"
        :error="errors[f.name]"
        :data-test="`round-field-${f.name}`"
        @change="commitParam(f.name)"
        @keydown.enter="commitParam(f.name)"
      />
      <AspInput
        v-for="(key, i) in IMPACT_KEYS"
        :key="key"
        v-model="drafts[key]"
        type="number"
        step="any"
        :label="i === 0 ? 'Impact x' : 'Impact y'"
        label-hint="impact"
        :hint="impactHint(i)"
        :error="errors[key]"
        :data-test="`round-field-${key}`"
        @change="commitImpact(key)"
        @keydown.enter="commitImpact(key)"
      />
    </fieldset>

    <fieldset class="round-panel__group">
      <legend class="round-panel__legend">Rules</legend>
      <AspInput
        v-model="drafts.supportArea"
        type="number"
        step="any"
        label="Support area"
        label-hint="supportArea"
        :hint="boundHint(boundFor('supportArea'))"
        :error="errors.supportArea"
        data-test="round-field-supportArea"
        @change="commitRule('supportArea')"
        @keydown.enter="commitRule('supportArea')"
      />
      <AspSelect
        v-for="s in sideFields"
        :key="s.name"
        :model-value="drafts[s.name]"
        :label="s.label"
        :label-hint="s.name"
        :options="sideOptions"
        :data-test="`round-field-${s.name}`"
        @update:model-value="(v) => commitChoice(s.name, v)"
      />
      <div class="round-panel__mend">
        <div class="round-panel__mend-label-row">
          <span id="round-mend-label" class="round-panel__mend-label">Mend</span>
          <AspLabelHint content="mend" label="Mend" />
        </div>
        <AspSegmented
          :model-value="drafts.mend"
          :options="mendOptions"
          size="sm"
          aria-label="Mend"
          data-test="round-field-mend"
          @update:model-value="(v) => commitChoice('mend', v)"
        />
      </div>
      <p v-if="errors.rules" class="round-panel__error" role="alert" data-test="round-rules-error">
        {{ errors.rules }}
      </p>
    </fieldset>

    <p class="round-panel__solver" role="status" data-test="round-solver">{{ solverText }}</p>

    <div class="round-panel__commands">
      <h3 class="round-panel__subtitle">Commands</h3>
      <p v-if="!commands.length" class="round-panel__muted" data-test="round-commands-empty">
        No commands yet. Tap the ice to play.
      </p>
      <ol v-else class="round-panel__list" data-test="round-commands">
        <li
          v-for="(c, i) in commands"
          :key="i"
          :class="{ 'round-panel__undone': i >= at }"
          :data-undone="i >= at ? 'true' : null"
        >
          {{ commandWords(c, sank[i]) }}
        </li>
      </ol>
    </div>

    <div class="round-panel__actions">
      <AspButton variant="secondary" size="sm" data-test="round-copy-link" @click="emit('copy-link')">
        Copy link
      </AspButton>
      <span v-if="copied" class="round-panel__muted" role="status" data-test="round-copied">Link copied.</span>
      <RouterLink
        v-if="seedOnly"
        class="round-panel__play-seed"
        :to="{ path: '/games/ice-breaker', query: { seed } }"
        data-test="round-play-seed"
      >
        Play this seed
      </RouterLink>
    </div>
  </section>
</template>

<script setup>
  import { computed, reactive, watch } from 'vue';
  import { AspButton, AspInput, AspLabelHint, AspSegmented, AspSelect } from '@aspirant/design-system';
  import { DEFAULT_PARAMS, resolveParams } from '../../lib/iceBreaker/shatter.js';
  import { DEFAULT_RULES, RULE_BOUNDS, resolveRules } from '../../lib/iceBreaker/rules.js';
  import { SEED_HINT, SEED_PATTERN } from '../../lib/iceBreaker/modes.js';
  import {
    IMPACT_KEYS,
    boundFor,
    boundHint,
    commandWords,
    engineRefusal,
    parseNumberText,
    solverWords,
  } from '../../lib/iceBreaker/console.js';

  const props = defineProps({
    seed: { type: String, required: true },
    params: { type: Object, required: true },
    rules: { type: Object, required: true },
    solver: { type: Object, default: null },
    solverElapsed: { type: Number, default: 0 },
    commands: { type: Array, required: true },
    at: { type: Number, required: true },
    sank: { type: Array, required: true },
    seedOnly: { type: Boolean, default: false },
    copied: { type: Boolean, default: false },
  });
  const emit = defineEmits(['seed', 'new-seed', 'params', 'rules', 'copy-link']);

  const LABELS = {
    width: 'Width',
    height: 'Height',
    cellCount: 'Pieces',
    falloff: 'Spread',
    minEdgeLength: 'Shortest shared edge',
  };
  const boardFields = Object.keys(LABELS).map((name) => ({
    name,
    label: LABELS[name],
    hint: boundHint(boundFor(name)),
  }));
  const sideFields = [
    { name: 'startSide', label: 'Start side' },
    { name: 'goalSide', label: 'Goal side' },
  ];
  const sideOptions = RULE_BOUNDS.startSide.oneOf.map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));
  const mendOptions = RULE_BOUNDS.mend.oneOf.map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));

  const resolvedParams = computed(() => resolveParams(props.params));
  const resolvedRules = computed(() => resolveRules(props.rules));
  const solverText = computed(() => solverWords(props.solver, props.solverElapsed));

  // What each field shows: the round's value until the admin types, then what
  // they typed, kept through a refusal (D13).
  const drafts = reactive({});
  const errors = reactive({});

  function resetDrafts() {
    const p = resolvedParams.value;
    const r = resolvedRules.value;
    drafts.seed = props.seed;
    for (const f of boardFields) drafts[f.name] = String(p[f.name]);
    drafts.impactX = p.impact ? String(p.impact.x) : '';
    drafts.impactY = p.impact ? String(p.impact.y) : '';
    drafts.supportArea = String(r.supportArea);
    drafts.startSide = r.startSide;
    drafts.goalSide = r.goalSide;
    drafts.mend = r.mend;
    for (const k of Object.keys(errors)) delete errors[k];
  }
  watch(() => [props.seed, props.params, props.rules], resetDrafts, { immediate: true, deep: true });

  function impactHint(i) {
    const p = resolvedParams.value;
    const hint = `0 to ${i === 0 ? p.width : p.height}`;
    return i === 0 ? `${hint}; empty: from the seed` : hint;
  }

  function commitSeed() {
    const text = String(drafts.seed ?? '').trim();
    if (text === props.seed) {
      delete errors.seed;
      return;
    }
    if (!SEED_PATTERN.test(text)) {
      errors.seed = `A seed is ${SEED_HINT.toLowerCase()} characters`;
      return;
    }
    delete errors.seed;
    emit('seed', text);
  }

  // Build the next parameters and let the engine judge them. A value equal
  // to the game's default is left out, so the link stays short.
  function tryParams(next, field) {
    const refusal = engineRefusal(() => resolveParams(next));
    if (refusal !== null) {
      errors[field] = refusal;
      return;
    }
    delete errors[field];
    for (const k of Object.keys(next)) {
      if (k !== 'impact' && next[k] === DEFAULT_PARAMS[k]) delete next[k];
    }
    if (next.impact === null) delete next.impact;
    if (JSON.stringify(next) !== JSON.stringify(props.params)) emit('params', next);
  }

  function commitParam(name) {
    tryParams({ ...props.params, [name]: parseNumberText(drafts[name]) }, name);
  }

  function commitImpact(key) {
    const x = String(drafts.impactX ?? '').trim();
    const y = String(drafts.impactY ?? '').trim();
    delete errors.impactX;
    delete errors.impactY;
    const impact = x === '' && y === '' ? null : { x: parseNumberText(x), y: parseNumberText(y) };
    tryParams({ ...props.params, impact }, key);
  }

  function tryRules(next, field) {
    const refusal = engineRefusal(() => resolveRules(next));
    if (refusal !== null) {
      errors[field] = refusal;
      return;
    }
    delete errors[field];
    for (const k of Object.keys(next)) if (next[k] === DEFAULT_RULES[k]) delete next[k];
    if (JSON.stringify(next) !== JSON.stringify(props.rules)) emit('rules', next);
  }

  function commitRule(name) {
    tryRules({ ...props.rules, [name]: parseNumberText(drafts[name]) }, name);
  }

  function commitChoice(name, value) {
    drafts[name] = value;
    // Both sides are judged together: the pair must differ.
    tryRules({ ...props.rules, startSide: drafts.startSide, goalSide: drafts.goalSide, mend: drafts.mend }, 'rules');
  }
</script>

<style scoped>
  .round-panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    text-align: left;
  }

  .round-panel__title {
    margin: 0;
    font-size: var(--text-lg);
  }

  .round-panel__subtitle {
    margin: 0 0 var(--space-xs);
    font-size: var(--text-md);
  }

  .round-panel__seed {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--space-sm);
  }

  .round-panel__group {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
    gap: var(--space-sm);
    margin: 0;
    padding: 0;
    border: 0;
  }

  .round-panel__legend {
    padding: 0;
    margin-bottom: var(--space-xs);
    font-weight: var(--font-weight-bold);
  }

  .round-panel__mend {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }

  /* Set as AspInput's label row, so Mend reads as the fields beside it. */
  .round-panel__mend-label-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }

  .round-panel__mend-label {
    font-size: var(--text-sm);
    font-weight: var(--font-weight-medium);
    line-height: 1.3;
  }

  .round-panel__error {
    grid-column: 1 / -1;
    margin: 0;
    color: var(--feedback-error-text);
  }

  .round-panel__solver {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }

  .round-panel__list {
    margin: 0;
    padding-left: 1.5em;
  }

  .round-panel__undone,
  .round-panel__muted {
    color: var(--text-muted);
  }

  .round-panel__muted {
    margin: 0;
  }

  .round-panel__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }
</style>
