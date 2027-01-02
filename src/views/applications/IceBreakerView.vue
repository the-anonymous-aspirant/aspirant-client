<template>
  <!-- Ice Breaker (system_3 #15407): cross a shattered ice floe with a
       penguin. With no query this page is the chooser (the ten levels and
       random mode); `?level=N` plays a fixed level and `?seed=S` a random-mode
       board. Under a board is its leaderboard, and a win posts its move list,
       which the server replays before it records the count (#15475). -->
  <div class="ice-breaker">
    <ApplicationHeader
      title="Ice Breaker"
      :back-to="round ? '/games/ice-breaker' : '/applications/games'"
      :back-label="round ? 'Ice Breaker' : 'Game Center'"
    >
      <h2 class="page-subtitle" data-test="application-subtitle">Get the penguin across the ice</h2>
    </ApplicationHeader>
    <p v-if="notice" class="ice-breaker__notice" role="status" data-test="ice-breaker-notice">
      {{ notice }}
    </p>

    <IceBreakerChooser v-if="!round" />

    <template v-else>
      <p
        v-if="round.kind === 'seed' && round.unwinnable"
        class="ice-breaker__notice"
        role="status"
        data-test="ice-breaker-unwinnable"
      >
        This seed has no way across. Pick another in random mode.
      </p>
      <IceBreakerPlay
        :key="round.mode"
        :board="round.board"
        :rules="round.rules"
        :label="round.label"
        :fewest-moves="round.fewestMoves"
        :has-next="round.kind === 'seed' || round.level < LEVELS.length"
        :next-label="round.kind === 'seed' ? 'Play a random seed' : 'Next level'"
        @next="goToNext"
        @move="resetSave"
        @mend="resetSave"
        @sink="resetSave"
        @win="onWin"
      >
        <template #win-extra>
          <p
            class="ice-breaker__save"
            role="status"
            :data-state="save.state"
            data-test="ice-breaker-save"
          >
            <template v-if="save.state === 'saving'">Saving your score…</template>
            <template v-else-if="save.state === 'saved'">Your score is saved.</template>
            <!-- The replay is deterministic, so a refused score would be refused
                 again: no Try again (design ack c102318, point 1). -->
            <template v-else-if="save.state === 'refused'"
              >Your score was not saved: {{ save.reason }}</template
            >
            <template v-else-if="save.state === 'failed'">
              Your score was not saved.
              <AspButton
                variant="secondary"
                size="sm"
                data-test="ice-breaker-save-retry"
                @click="submit"
              >
                Try again
              </AspButton>
            </template>
          </p>
        </template>
      </IceBreakerPlay>
      <p class="ice-breaker__how" data-test="ice-breaker-how">
        Tap a piece next to the penguin to step onto it, or hold a crack to mend it. Each counts as
        a move. Only white ice holds the penguin. Mending joins two pieces so they hold together.
      </p>
      <IceBreakerLeaderboard
        ref="leaderboard"
        :mode="round.mode"
        :label="round.label"
        :your-best="round.kind === 'level' ? progress[String(round.level)] || 0 : 0"
      />
    </template>

    <!-- Admin only (§3.196, §3.204 Decision 1): the console is its own page;
         the chip marks the link on a page every signed-in player opens. -->
    <p v-if="isAdmin" class="ice-breaker__console" data-test="ice-breaker-console-link">
      <AspBadge variant="chip" size="sm" data-test="role-marker">Admin only</AspBadge>
      <RouterLink :to="consoleLink">Console</RouterLink>
    </p>
  </div>
</template>

<script setup>
  import axios from 'axios';
  import { computed, reactive, ref, watch } from 'vue';
  import { useRoute, useRouter } from 'vue-router';
  import { AspBadge, AspButton } from '@aspirant/design-system';
  import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
  import IceBreakerChooser from '../../components/iceBreaker/IceBreakerChooser.vue';
  import IceBreakerLeaderboard from '../../components/iceBreaker/IceBreakerLeaderboard.vue';
  import IceBreakerPlay from '../../components/iceBreaker/IceBreakerPlay.vue';
  import { LEVELS } from '../../lib/iceBreaker/levels.js';
  import {
    cryptoRandom,
    randomSeed,
    resolveQuery,
    roundForLevel,
    roundForSeed,
    scorePayload,
  } from '../../lib/iceBreaker/modes.js';
  import { readProgress, recordWin } from '../../lib/iceBreaker/progress.js';
  import { meetsTier, TIER } from '../../lib/tiers.js';

  const route = useRoute();
  const router = useRouter();

  // Display only: the router and the server are the gate (§3.196 Decision 4).
  const isAdmin = meetsTier(localStorage.getItem('user_role'), TIER.admin);
  // The console opens on the board being played when it is a seed.
  const consoleLink = computed(() => ({
    path: '/games/ice-breaker/console',
    query: round.value?.kind === 'seed' ? { seed: round.value.seed } : {},
  }));

  // A query that names nothing playable is replaced, and the page says so
  // once; it never falls back silently (design ack c102078 on system_3
  // #15474, point 6). An unknown `?level=` becomes level 1; a bad `?seed=`
  // shows the chooser. Neither repeats arbitrary text from the link
  // (security, c102297 on #15474).
  const notice = ref('');
  let keepNotice = false;

  const resolved = computed(() => resolveQuery(route.query));

  watch(
    resolved,
    (r) => {
      if (r.notice) {
        notice.value = r.notice;
        keepNotice = true;
        const query = { ...route.query };
        delete query.level;
        delete query.seed;
        if (r.kind === 'level') query.level = String(r.level);
        router.replace({ query });
        return;
      }
      if (keepNotice) {
        // The replace itself lands here; keep the notice for it, once.
        keepNotice = false;
        return;
      }
      notice.value = '';
    },
    { immediate: true }
  );

  const round = computed(() => {
    const r = resolved.value;
    if (r.kind === 'level') return roundForLevel(r.level);
    if (r.kind === 'seed') return roundForSeed(r.seed);
    return null;
  });

  // A level's next board is the next level; a seed's is a fresh random seed.
  function goToNext() {
    const r = round.value;
    if (r.kind === 'seed') router.push({ query: { seed: randomSeed(cryptoRandom) } });
    else router.push({ query: { level: String(r.level + 1) } });
  }

  // This device's best per level (progress.js), shown beside the leaderboard.
  const progress = ref(readProgress());

  // The last win's score and where its save stands. A new move, mend or
  // sink starts another round, so the status goes with the old one.
  const save = reactive({ state: 'idle', reason: '', payload: null });
  const leaderboard = ref(null);

  function resetSave() {
    save.state = 'idle';
    save.reason = '';
    save.payload = null;
  }

  watch(() => round.value?.mode, resetSave);

  function onWin(win) {
    if (round.value.kind === 'level') progress.value = recordWin(round.value.level, win.moves);
    save.payload = scorePayload(round.value.mode, win);
    submit();
  }

  async function submit() {
    const payload = save.payload;
    if (!payload) return;
    save.state = 'saving';
    save.reason = '';
    try {
      await axios.post('/api/games/scores', payload);
      if (save.payload !== payload) return;
      save.state = 'saved';
      leaderboard.value?.load();
    } catch (err) {
      if (save.payload !== payload) return;
      const reason = replayRefusal(err);
      save.state = reason ? 'refused' : 'failed';
      save.reason = reason;
    }
  }

  // The server's replay refusal (422 replay_refused) is a fixed sentence that
  // never quotes the submitted text (aspirant-server B2), so it is shown as
  // sent. Anything else is a failure worth another try.
  function replayRefusal(err) {
    const res = err?.response;
    const message = res?.data?.error?.message;
    if (res?.status !== 422 || res?.data?.error?.code !== 'replay_refused') return '';
    if (typeof message !== 'string' || message.length > 200) return '';
    return /[.!?]$/.test(message) ? message : `${message}.`;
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

  .ice-breaker__console {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    margin: 0;
  }

  .ice-breaker__save {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    margin: 0;
  }

  .ice-breaker__save[data-state='idle'] {
    display: none;
  }
</style>
