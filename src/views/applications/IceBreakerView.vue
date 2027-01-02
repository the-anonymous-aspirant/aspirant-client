<template>
  <!-- Ice Breaker (system_3 #15407): cross a shattered ice floe with a
       penguin. This page plays one of the ten fixed levels, `?level=N`
       (default 1). The Game Center tile, a level picker, random mode and the
       leaderboards come with #15475 (C2). -->
  <div class="ice-breaker">
    <ApplicationHeader title="Ice Breaker" back-to="/applications/games" back-label="Game Center">
      <h2 class="page-subtitle" data-test="application-subtitle">Get the penguin across the ice</h2>
    </ApplicationHeader>
    <p v-if="notice" class="ice-breaker__notice" role="status" data-test="ice-breaker-notice">
      {{ notice }}
    </p>
    <IceBreakerPlay
      :board="board"
      :rules="level.rules"
      :label="`Level ${level.level}`"
      :fewest-moves="level.minMoves"
      :has-next="level.level < LEVELS.length"
      @next="goToLevel(level.level + 1)"
    />
    <p class="ice-breaker__how" data-test="ice-breaker-how">
      Tap a piece next to the penguin to step onto it, or hold a crack to mend it. Each counts as a
      move. Only white ice holds the penguin. Mending joins two pieces so they hold together.
    </p>
  </div>
</template>

<script setup>
  import { computed, ref, watch } from 'vue';
  import { useRoute, useRouter } from 'vue-router';
  import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
  import IceBreakerPlay from '../../components/iceBreaker/IceBreakerPlay.vue';
  import { generateBoard } from '../../lib/iceBreaker/board.js';
  import { LEVELS, getLevel } from '../../lib/iceBreaker/levels.js';

  const route = useRoute();
  const router = useRouter();

  // A `?level=` that names no level is replaced with level 1, and the page
  // says so once, above the board; it never defaults silently (design ack
  // c102078 on system_3 #15474, point 6). No `?level=` at all is level 1.
  const notice = ref('');
  let replacedFrom = null;

  function parseLevel(raw) {
    if (raw === undefined) return 1;
    const text = Array.isArray(raw) ? String(raw[0] ?? '') : String(raw);
    const n = /^[0-9]+$/.test(text) ? Number(text) : NaN;
    return Number.isInteger(n) && n >= 1 && n <= LEVELS.length ? n : null;
  }

  watch(
    () => route.query.level,
    (raw) => {
      const n = parseLevel(raw);
      if (n === null) {
        const text = Array.isArray(raw) ? String(raw[0] ?? '') : String(raw);
        notice.value = `There is no level ${text}. Showing level 1.`;
        replacedFrom = text;
        router.replace({ query: { ...route.query, level: '1' } });
        return;
      }
      if (replacedFrom !== null) {
        // The replace itself lands here; keep the notice for it, once.
        replacedFrom = null;
        return;
      }
      notice.value = '';
    },
    { immediate: true }
  );

  const level = computed(() => getLevel(parseLevel(route.query.level) ?? 1));
  const board = computed(() => generateBoard(level.value.seed, level.value.params));

  function goToLevel(n) {
    router.push({ query: { ...route.query, level: String(n) } });
  }
</script>

<style scoped>
  /* The app's own gutter places the header, as on every application page. */
  .ice-breaker {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-sm);
    width: 100%;
    max-width: 960px;
    text-align: left;
  }

  .ice-breaker__notice {
    margin: 0;
    color: var(--text-body);
  }

  .ice-breaker__how {
    margin: 0;
    color: var(--text-muted);
  }
</style>
