<template>
  <!-- One Ice Breaker leaderboard (system_3 #15475, design ack c102318): the
       board for one level or one played seed, in the server's order (fewest
       moves, then the earlier run; each player's best run once, B1). Reads
       only; the play view posts the score. -->
  <section class="ice-breaker-board" data-test="ice-breaker-leaderboard" :data-state="state">
    <h3 class="ice-breaker-board__title">Leaderboard · {{ label }}</h3>
    <p v-if="yourBest > 0" class="ice-breaker-board__note" data-test="ice-breaker-your-best">
      Your best on this device: {{ yourBest }} {{ yourBest === 1 ? 'move' : 'moves' }}.
    </p>
    <p
      v-if="state === 'loading'"
      class="ice-breaker-board__note"
      data-test="ice-breaker-leaderboard-loading"
    >
      Loading the leaderboard…
    </p>
    <div v-else-if="state === 'error'" class="ice-breaker-board__note" role="alert">
      <span data-test="ice-breaker-leaderboard-error">The leaderboard could not load.</span>
      <AspButton
        variant="secondary"
        size="sm"
        data-test="ice-breaker-leaderboard-retry"
        @click="load"
      >
        Retry
      </AspButton>
    </div>
    <p
      v-else-if="rows.length === 0"
      class="ice-breaker-board__note"
      data-test="ice-breaker-leaderboard-empty"
    >
      No one has crossed this board yet.
    </p>
    <template v-else>
      <AspDataTable
        class="ice-breaker-board__table"
        :columns="COLUMNS"
        :rows="rows"
        :row-attrs="rowAttrs"
        caption="Fewest moves first"
      >
        <template #cell-rank="{ index }">{{ index + 1 }}</template>
        <template #cell-username="{ row }">
          <span class="ice-breaker-board__name" data-test="ice-breaker-leaderboard-name">{{
            row.username
          }}</span>
        </template>
        <template #cell-score="{ row }">
          <span data-test="ice-breaker-leaderboard-moves">{{ row.score }}</span>
        </template>
        <template #cell-date="{ row }">{{ dateText(row.created_at) }}</template>
      </AspDataTable>
      <p class="ice-breaker-board__note" data-test="ice-breaker-leaderboard-total">
        {{ total }} {{ total === 1 ? 'player' : 'players' }}. Each player's best run counts, and a
        tie goes to whoever got there first.
      </p>
    </template>
  </section>
</template>

<script setup>
  import axios from 'axios';
  import { ref, watch } from 'vue';
  import { AspButton, AspDataTable } from '@aspirant/design-system';
  import { leaderboardPath } from '../../lib/iceBreaker/modes.js';

  const props = defineProps({
    mode: { type: String, required: true },
    label: { type: String, required: true },
    // This device's best on the board, or 0 to show no line.
    yourBest: { type: Number, default: 0 },
  });

  // The games' one table grammar (GameTimeline.vue): rank is the row's place.
  const COLUMNS = [
    { key: 'rank', label: 'Rank', sortable: false },
    { key: 'username', label: 'Player', sortable: false, role: 'identity' },
    { key: 'score', label: 'Moves', sortable: false, align: 'right', role: 'figure' },
    { key: 'date', label: 'Date', sortable: false },
  ];

  const state = ref('loading');
  const rows = ref([]);
  const total = ref(0);
  let requestId = 0;

  const rowAttrs = () => ({ 'data-test': 'ice-breaker-leaderboard-row' });

  async function load() {
    const id = ++requestId;
    state.value = 'loading';
    try {
      const { data } = await axios.get(leaderboardPath(props.mode));
      if (id !== requestId) return;
      rows.value = Array.isArray(data?.items) ? data.items : [];
      total.value = Number.isInteger(data?.total) ? data.total : rows.value.length;
      state.value = 'ready';
    } catch {
      // A failed read is never shown as an empty board.
      if (id !== requestId) return;
      state.value = 'error';
    }
  }

  function dateText(iso) {
    const d = iso ? new Date(iso) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString() : '-';
  }

  watch(() => props.mode, load, { immediate: true });

  defineExpose({ load });
</script>

<style scoped>
  .ice-breaker-board {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    margin-top: var(--space-md);
  }

  .ice-breaker-board__title {
    margin: 0;
    font-size: var(--text-lg);
    color: var(--text-heading-card);
  }

  .ice-breaker-board__note {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    margin: 0;
    color: var(--text-muted);
  }

  /* A long name wraps and its row grows; it is never cut. */
  .ice-breaker-board__name {
    overflow-wrap: anywhere;
  }
</style>
