<template>
  <!-- The Ice Breaker admin console (system_3 #15476, §3.204). Admin only,
       its own lazy file: nothing a player loads imports it (Decision 1). It
       runs the game's real play view with the Round panel beside it and the
       transport row under it (Decisions 2 to 4). Every step and mend is a
       command kept in the URL, so a reload, Back or a shared link returns the
       same round (Decision 5). Nothing played here is ever scored (Decision 7):
       this page makes no request at all. -->
  <div class="ice-breaker-console">
    <ApplicationHeader title="Ice Breaker console" back-to="/games/ice-breaker" back-label="Ice Breaker" />

    <p
      v-for="(text, i) in shownNotices"
      :key="i"
      class="ice-breaker-console__notice"
      role="status"
      data-test="console-notice"
    >
      {{ text }}
    </p>

    <!-- No pin-primary yet: at 390 the DS's pinned pane drew the panel's
         fields over the board and sat under the phone top bar (#15669).
         §3.204 Decision 2's fallback is an unpinned pane (design ack c102619). -->
    <AspSplitPane
      v-if="round.seed"
      :open="panelsOpen"
      ratio="2:1"
      close-label="Hide panels"
      secondary-label="Round"
      @close="panelsOpen = false"
    >
      <template #primary>
        <div class="ice-breaker-console__game">
          <IceBreakerPlay
            :board="board"
            :rules="resolvedRules"
            :label="`Seed ${round.seed}`"
            note="Never scored"
            :commands="appliedText"
            :show-restart="false"
            :fewest-moves="solver && solver.solved ? solver.minMoves : 0"
            @move="(e) => addCommand(`m${e.piece}`)"
            @sink="(e) => addCommand(`m${e.piece}`)"
            @mend="(e) => addCommand(`e${e.edge}`)"
            @restart="setAt(0)"
          />
          <div class="ice-breaker-console__transport" data-test="console-transport">
            <AspButton variant="secondary" size="sm" :disabled="at === 0" data-test="console-restart" @click="setAt(0)">
              Restart
            </AspButton>
            <AspButton variant="secondary" size="sm" :disabled="at === 0" data-test="console-undo" @click="setAt(at - 1)">
              Undo
            </AspButton>
            <span class="ice-breaker-console__count" data-test="console-count">
              Command {{ at }} of {{ round.commands.length }}
            </span>
            <AspButton
              variant="secondary"
              size="sm"
              :disabled="at >= redoLimit"
              data-test="console-redo"
              @click="setAt(at + 1)"
            >
              Redo
            </AspButton>
            <AspButton
              v-if="!panelsOpen"
              variant="secondary"
              size="sm"
              class="ice-breaker-console__show"
              data-test="console-show-panels"
              @click="panelsOpen = true"
            >
              Show panels
            </AspButton>
          </div>
        </div>
      </template>
      <template #secondary>
        <IceBreakerRoundPanel
          :seed="round.seed"
          :params="round.params"
          :rules="round.rules"
          :solver="solver"
          :solver-elapsed="solverElapsed"
          :commands="round.commands"
          :at="at"
          :sank="replayAll.sank"
          :seed-only="seedOnly"
          :copied="copied"
          @seed="(seed) => changeBoard({ seed })"
          @new-seed="changeBoard({ seed: newSeed(cryptoRandom) })"
          @params="(params) => changeBoard({ params })"
          @rules="(rules) => changeBoard({ rules })"
          @copy-link="copyLink"
        />
      </template>
    </AspSplitPane>
  </div>
</template>

<script setup>
  import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
  import { useRoute, useRouter } from 'vue-router';
  import { AspButton, AspSplitPane } from '@aspirant/design-system';
  import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
  import IceBreakerPlay from '../../components/iceBreaker/IceBreakerPlay.vue';
  import IceBreakerRoundPanel from '../../components/iceBreaker/IceBreakerRoundPanel.vue';
  import { generateBoard } from '../../lib/iceBreaker/board.js';
  import { cryptoRandom } from '../../lib/iceBreaker/modes.js';
  import { resolveParams } from '../../lib/iceBreaker/shatter.js';
  import { resolveRules } from '../../lib/iceBreaker/rules.js';
  import {
    consoleQuery,
    isSeedOnly,
    newSeed,
    readConsoleQuery,
    refusedCommandNotice,
    replayCommands,
  } from '../../lib/iceBreaker/console.js';

  // How long the solver may run before the panel reads "Solver gave up".
  const SOLVER_BUDGET_MS = 10000;

  const route = useRoute();
  const router = useRouter();

  const round = computed(() => readConsoleQuery(route.query));

  // A link with refused values, or none at all, is replaced by the round it
  // does name; the notices stay for that one replace (as IceBreakerView does).
  const linkNotices = ref([]);
  let keepNotices = false;
  watch(
    round,
    (r) => {
      if (!r.seed || r.notices.length) {
        linkNotices.value = r.notices;
        keepNotices = true;
        router.replace({ query: consoleQuery({ ...r, seed: r.seed || newSeed(cryptoRandom) }) });
        return;
      }
      if (keepNotices) {
        keepNotices = false;
        return;
      }
      linkNotices.value = [];
    },
    { immediate: true }
  );

  // Keyed on their values: every URL change reads a new round object, and a
  // new board object would make the play view start its round over (and cut
  // a sink short) on every command. A computed string that is unchanged does
  // not trigger what reads it.
  const boardKey = computed(() => JSON.stringify([round.value.seed || 'x', round.value.params]));
  const rulesKey = computed(() => JSON.stringify(round.value.rules));
  const board = computed(() => {
    const [seed, params] = JSON.parse(boardKey.value);
    return generateBoard(seed, params);
  });
  const resolvedRules = computed(() => resolveRules(JSON.parse(rulesKey.value)));

  // Every command replayed, for the list's "sank" marks and the first one the
  // engine refuses; the cursor never passes that one.
  const replayAll = computed(() =>
    replayCommands(board.value, resolvedRules.value, round.value.commands, round.value.commands.length)
  );
  const redoLimit = computed(() => replayAll.value.refused?.index ?? round.value.commands.length);
  const at = computed(() => Math.min(round.value.at, redoLimit.value));
  const appliedText = computed(() => round.value.commands.slice(0, at.value).join(','));

  const shownNotices = computed(() => {
    const out = [...linkNotices.value];
    const refused = replayAll.value.refused;
    if (refused && round.value.at > refused.index) out.push(refusedCommandNotice(refused));
    return out;
  });

  const seedOnly = computed(() => isSeedOnly(round.value));
  const panelsOpen = ref(true);

  // A command or a cursor move replaces the URL; a board change adds a
  // history entry, so Back returns the board before it (Decision 5).
  function writeRound(next, push = false) {
    const query = consoleQuery(next);
    return push ? router.push({ query }) : router.replace({ query });
  }

  function addCommand(token) {
    const commands = round.value.commands.slice(0, at.value).concat(token);
    writeRound({ ...round.value, commands, at: commands.length });
  }

  function setAt(n) {
    writeRound({ ...round.value, at: Math.max(0, Math.min(n, redoLimit.value)) });
  }

  function changeBoard(change) {
    writeRound({ ...round.value, ...change, commands: [], at: 0 }, true);
  }

  // The solver runs in a worker: a large board takes seconds (#15476). One
  // worker at a time, ended on a new board, on leaving and at the budget.
  const solver = shallowRef(null);
  // Whole seconds since the board was committed, counted while it solves.
  const solverElapsed = ref(0);
  let worker = null;
  let budget = 0;
  let ticker = 0;

  function stopSolver() {
    clearTimeout(budget);
    clearInterval(ticker);
    budget = 0;
    ticker = 0;
    worker?.terminate();
    worker = null;
  }

  function startSolver() {
    stopSolver();
    solver.value = null;
    solverElapsed.value = 0;
    if (!round.value.seed) return;
    const startedAt = Date.now();
    ticker = setInterval(() => {
      solverElapsed.value = Math.floor((Date.now() - startedAt) / 1000);
    }, 250);
    const w = new Worker(new URL('../../lib/iceBreaker/solverWorker.js', import.meta.url), { type: 'module' });
    worker = w;
    w.onmessage = (event) => {
      if (worker !== w) return;
      solver.value = event.data;
      stopSolver();
    };
    budget = setTimeout(() => {
      if (worker !== w) return;
      solver.value = { solved: false, minMoves: 0, reason: 'state-bound' };
      stopSolver();
    }, SOLVER_BUDGET_MS);
    w.postMessage({
      seed: round.value.seed,
      params: { ...resolveParams(round.value.params) },
      rules: { ...resolvedRules.value },
    });
  }

  watch(
    () => JSON.stringify([round.value.seed, round.value.params, round.value.rules]),
    startSolver,
    { immediate: true }
  );
  onBeforeUnmount(stopSolver);

  const copied = ref(false);
  let copiedTimer = 0;
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      copied.value = true;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copied.value = false), 2000);
    } catch {
      copied.value = false;
    }
  }
  onBeforeUnmount(() => clearTimeout(copiedTimer));
</script>

<style scoped>
  .ice-breaker-console {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-sm);
    width: 100%;
    max-width: 1400px;
    text-align: left;
  }

  .ice-breaker-console__notice {
    margin: 0;
    color: var(--text-body);
  }

  .ice-breaker-console__game {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .ice-breaker-console__transport {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }

  .ice-breaker-console__count {
    color: var(--text-body);
    font-variant-numeric: tabular-nums;
  }

  .ice-breaker-console__show {
    margin-left: auto;
  }
</style>
