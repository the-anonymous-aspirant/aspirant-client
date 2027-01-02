<template>
  <!-- The Ice Breaker chooser (system_3 #15475): the ten fixed levels with
       this device's progress first, then random mode, where the player names
       a seed (or draws one) and gets that seed's own board and leaderboard. -->
  <div class="ice-breaker-chooser" data-test="ice-breaker-chooser">
    <section class="ice-breaker-chooser__section" aria-labelledby="ice-breaker-levels-title">
      <h3 id="ice-breaker-levels-title" class="ice-breaker-chooser__title">Levels</h3>
      <ol class="ice-breaker-chooser__levels">
        <li v-for="lvl in levels" :key="lvl.level">
          <router-link
            class="ice-breaker-chooser__level"
            :class="{ 'ice-breaker-chooser__level--best': lvl.atFewest }"
            :to="{ query: { level: String(lvl.level) } }"
            :data-test="`ice-breaker-level-${lvl.level}`"
          >
            <span class="ice-breaker-chooser__level-name">Level {{ lvl.level }}</span>
            <span class="ice-breaker-chooser__level-best" data-test="ice-breaker-level-best">
              {{ lvl.best ? `Best ${lvl.best}` : 'Not played' }}
              <template v-if="lvl.atFewest">
                <span class="ice-breaker-chooser__check" aria-hidden="true">✓</span>
                <span class="ice-breaker-chooser__hidden">the fewest possible</span>
              </template>
            </span>
            <span class="ice-breaker-chooser__level-fewest" data-test="ice-breaker-level-fewest">
              Fewest {{ lvl.minMoves }}
            </span>
          </router-link>
        </li>
      </ol>
      <p class="ice-breaker-chooser__note">Progress is saved on this device.</p>
    </section>

    <section class="ice-breaker-chooser__section" aria-labelledby="ice-breaker-random-title">
      <h3 id="ice-breaker-random-title" class="ice-breaker-chooser__title">Random mode</h3>
      <p class="ice-breaker-chooser__note">
        Every seed is its own board, with its own leaderboard. Share a seed to race a friend on it.
      </p>
      <form class="ice-breaker-chooser__seed" novalidate @submit.prevent="playSeed">
        <div class="ice-breaker-chooser__seed-input">
          <AspInput
            v-model="seed"
            label="Seed"
            :hint="SEED_HINT"
            :error="seedError"
            maxlength="24"
            autocomplete="off"
            spellcheck="false"
            data-test="ice-breaker-seed"
          />
        </div>
        <div class="ice-breaker-chooser__seed-actions">
          <AspButton
            type="button"
            variant="secondary"
            data-test="ice-breaker-random-seed"
            @click="drawSeed"
          >
            Random seed
          </AspButton>
          <AspButton type="submit" variant="primary" data-test="ice-breaker-play-seed"
            >Play</AspButton
          >
        </div>
      </form>
    </section>
  </div>
</template>

<script setup>
  import { computed, ref, watch } from 'vue';
  import { useRouter } from 'vue-router';
  import { AspButton, AspInput } from '@aspirant/design-system';
  import { LEVELS } from '../../lib/iceBreaker/levels.js';
  import {
    SEED_HINT,
    cryptoRandom,
    isValidSeed,
    randomSeed,
    seedIsUnwinnable,
  } from '../../lib/iceBreaker/modes.js';
  import { readProgress } from '../../lib/iceBreaker/progress.js';

  const router = useRouter();
  const progress = readProgress();

  const levels = computed(() =>
    LEVELS.map((l) => {
      const best = progress[String(l.level)] ?? 0;
      return {
        level: l.level,
        minMoves: l.minMoves,
        best,
        atFewest: best > 0 && best <= l.minMoves,
      };
    })
  );

  const seed = ref('');
  const seedError = ref('');
  watch(seed, () => {
    seedError.value = '';
  });

  function drawSeed() {
    seed.value = randomSeed(cryptoRandom);
  }

  function playSeed() {
    const text = seed.value.trim();
    if (!isValidSeed(text)) {
      seedError.value =
        text === '' ? 'Enter a seed, or pick Random seed.' : `Use ${SEED_HINT.toLowerCase()}.`;
      return;
    }
    if (seedIsUnwinnable(text)) {
      seedError.value = 'This seed has no way across. Try another.';
      return;
    }
    router.push({ query: { seed: text } });
  }
</script>

<style scoped>
  .ice-breaker-chooser {
    display: flex;
    flex-direction: column;
    gap: var(--space-xl);
  }

  .ice-breaker-chooser__section {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  /* Section headings sit on the page, in the page's ink. */
  .ice-breaker-chooser__title {
    margin: 0;
    font-size: var(--text-lg);
    color: var(--text-on-light);
  }

  .ice-breaker-chooser__note {
    margin: 0;
    color: var(--text-muted);
  }

  .ice-breaker-chooser__levels {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: var(--space-sm);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .ice-breaker-chooser__level {
    display: flex;
    flex-direction: column;
    position: relative;
    gap: 2px;
    height: 100%;
    box-sizing: border-box;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
    background: var(--surface-card);
    /* The card is dark in both themes, so its text is the on-dark ink, as
       ApplicationCard's is. */
    color: var(--text-on-dark);
    text-decoration: none;
    transition: border-color var(--transition-moderate);
  }

  .ice-breaker-chooser__level:hover {
    border-color: var(--brand-primary);
  }

  .ice-breaker-chooser__level:focus-visible {
    outline: none;
    box-shadow: var(--shadow-focus);
  }

  .ice-breaker-chooser__level-name {
    font-weight: bold;
    color: var(--text-heading-card);
  }

  .ice-breaker-chooser__check {
    color: var(--feedback-success);
  }

  .ice-breaker-chooser__level-best {
    font-size: var(--text-sm);
  }

  .ice-breaker-chooser__level-fewest {
    font-size: var(--text-sm);
    opacity: 0.8;
  }

  .ice-breaker-chooser__hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .ice-breaker-chooser__seed {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--space-sm);
  }

  .ice-breaker-chooser__seed-input {
    flex: 1 1 16rem;
    max-width: 24rem;
  }

  .ice-breaker-chooser__seed-actions {
    display: flex;
    gap: var(--space-sm);
    /* Level with the input, below its label row. */
    padding-top: 1.75rem;
  }

  @media (max-width: 640px) {
    .ice-breaker-chooser__levels {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .ice-breaker-chooser__seed-actions {
      padding-top: 0;
    }
  }
</style>
