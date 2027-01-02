<template>
  <!-- The Ice Breaker play view (system_3 #15474, design ack c102078). The
       admin console (#15482) draws this same component, not a copy (§3.204
       Decision 2): what is tuned there is what players get. The chrome around
       the canvas is the design system's; the canvas is the game's own art and
       is not themed. -->
  <section ref="root" class="ice-breaker-play" :data-phase="phase" data-test="ice-breaker-play">
    <div class="ice-breaker-play__status">
      <p class="ice-breaker-play__moves" data-test="ice-breaker-moves">{{ movesLine }}</p>
      <div class="ice-breaker-play__actions">
        <!-- Stops every game sound, the ambient loop included (WCAG 1.4.2);
             a checkbox, so its label never changes (design ack c102790). -->
        <AspCheckbox
          :model-value="soundOn"
          label="Sound"
          data-test="ice-breaker-sound"
          @update:model-value="setSound"
        />
        <AspButton
          v-if="showRestart"
          variant="secondary"
          size="sm"
          data-test="ice-breaker-restart"
          @click="restartRound"
        >
          Restart
        </AspButton>
      </div>
    </div>
    <div ref="frame" class="ice-breaker-play__frame">
      <canvas
        ref="canvas"
        class="ice-breaker-play__canvas"
        role="img"
        tabindex="0"
        :aria-label="canvasLabel"
        data-test="ice-breaker-canvas"
        :data-pieces="board.pieces.length"
        :data-board="boardDigest"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="cancelPress"
        @pointerleave="onPointerLeave"
        @keydown="onKeyDown"
        @focus="onFocus"
        @blur="onBlur"
        @contextmenu.prevent
      />
    </div>
    <p class="ice-breaker-play__message" aria-live="polite" data-test="ice-breaker-status">
      {{ message }}
    </p>
    <div v-if="phase === 'won'" class="ice-breaker-play__win" data-test="ice-breaker-win">
      <p class="ice-breaker-play__win-text">
        You reached the far bank in {{ movesText(game.moves) }}.<template v-if="fewestMoves">
          The fewest possible is {{ fewestMoves }}.</template
        >
      </p>
      <!-- The page's own line about the win, such as whether its score saved (#15475). -->
      <slot name="win-extra" />
      <div class="ice-breaker-play__win-actions">
        <AspButton
          v-if="hasNext"
          variant="primary"
          data-test="ice-breaker-next"
          @click="emit('next')"
        >
          {{ nextLabel }}
        </AspButton>
        <AspButton
          :variant="hasNext ? 'secondary' : 'primary'"
          data-test="ice-breaker-play-again"
          @click="restartRound"
        >
          Play again
        </AspButton>
      </div>
    </div>
  </section>
</template>

<script setup>
  import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
  import { AspButton, AspCheckbox } from '@aspirant/design-system';
  import {
    BANK,
    canStep,
    createGame,
    mend,
    move,
    parseMoves,
    serializeMoves,
    stability,
  } from '../../lib/iceBreaker/rules.js';
  import {
    ARROWS,
    DEFAULT_MARK_TONES,
    drawFrame,
    edgeAt,
    layoutBoard,
    penguinPoint,
    pieceAt,
    pieceCentrePx,
    pieceInDirection,
    tapTarget,
    toBoard,
  } from '../../lib/iceBreaker/render.js';
  import {
    playSound,
    setAmbient,
    setSoundEnabled,
    soundEnabled,
    wakeSound,
  } from '../../lib/iceBreaker/sound.js';
  import { loadImage, pickLook } from '../../lib/iceBreaker/assets.js';
  import { serializeBoard } from '../../lib/iceBreaker/board.js';
  import { hashSeed } from '../../lib/iceBreaker/rng.js';

  // How long a press on a crack must last to mend it, and how far the finger
  // may drift before the press is neither a hold nor a tap.
  const HOLD_MS = 500;
  const SLOP_PX = 10;
  // The opening: the snowball drops, then the ice cracks outward from it.
  const DROP_MS = 400;
  const SPREAD_MS = 600;
  const SINK_MS = 500;
  const OPENING_CRACKS = 3;
  const MAX_WIDTH_PX = 960;

  const props = defineProps({
    // A board from generateBoard() and the rules for it (rules.js).
    board: { type: Object, required: true },
    rules: { type: Object, default: () => ({}) },
    // Names the round in the status row, e.g. "Level 2".
    label: { type: String, default: '' },
    // The proven fewest moves, stated on the win (levels.js minMoves).
    fewestMoves: { type: Number, default: 0 },
    // Whether the win offers a next board (emits `next`), and its label:
    // "Next level" on a level, "Play a random seed" in random mode (#15475).
    hasNext: { type: Boolean, default: false },
    nextLabel: { type: String, default: 'Next level' },
    // A page that keeps the round's moves itself (the admin console, #15476)
    // passes them here, as a move string ("m3,e12"): the round is replayed
    // from them, with no sound or animation, whenever they differ from the
    // moves this view has made. Null: the view keeps its own round.
    commands: { type: String, default: null },
    // Appended to the status row, e.g. "Never scored" in the console.
    note: { type: String, default: '' },
    showRestart: { type: Boolean, default: true },
  });
  const emit = defineEmits(['move', 'mend', 'sink', 'win', 'next', 'restart']);

  const root = ref(null);
  const frame = ref(null);
  const canvas = ref(null);
  const game = shallowRef(createGame(props.board, props.rules));
  // Bumped on every change to the game, which Vue does not watch inside.
  const version = ref(0);

  function prefersReducedMotion() {
    return (
      typeof window !== 'undefined' &&
      !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
  }

  // Under reduced motion there is no opening, so the first render is in play.
  let reducedMotion = prefersReducedMotion();
  const phase = ref(reducedMotion ? 'play' : 'opening');
  const message = ref('');
  const layout = shallowRef(null);

  let motionQuery = null;
  let resizeObserver = null;
  let raf = 0;
  let press = null;
  let anim = null;
  let tones = DEFAULT_MARK_TONES;
  // While the penguin sinks, the frame shows the round as it was.
  let sinking = null;
  // The keyboard: a cursor piece, and in mend mode the crack it points at.
  let cursor = -1;
  let focused = false;
  // The cursor is for the keyboard: a tap also focuses the canvas, and must
  // not leave a dashed cursor behind it.
  let keyboardFocus = false;
  let mendMode = null; // { edges: [edge ids], index }
  // Every step and mend since the round began, a sinking step included (a
  // sink restarts the game's own log, not this one). The `commands` prop is
  // compared with it.
  let applied = [];

  function movesText(n) {
    return n === 1 ? '1 move' : `${n} moves`;
  }

  // A digest of the board this view draws, so a test can tell which board it
  // is (#15475: every random-mode board has 40 pieces).
  const boardHash = computed(() => hashSeed(serializeBoard(props.board)));
  const boardDigest = computed(() => boardHash.value.toString(16));

  // ---------- the operator's pieces (#15477) ----------

  // The same board always gets the same tile, rim and ambient loop.
  const look = computed(() => pickLook(boardHash.value));
  const textures = shallowRef({ grain: null, rim: null });
  const soundOn = ref(soundEnabled());
  let leaving = false;

  function loadTextures() {
    const want = look.value;
    Promise.all([loadImage(want.grain), loadImage(want.rim)]).then(([grain, rim]) => {
      if (leaving || look.value !== want) return;
      textures.value = { grain, rim };
      draw();
    });
  }

  function setSound(on) {
    setSoundEnabled(on);
    soundOn.value = soundEnabled();
    if (soundOn.value) wakeSound();
  }

  function syncAmbient() {
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    setAmbient(leaving || hidden || phase.value === 'won' ? null : look.value.ambient);
  }

  const movesLine = computed(() => {
    void version.value;
    const parts = [movesText(game.value.moves)];
    if (props.label) parts.unshift(props.label);
    if (props.note) parts.push(props.note);
    return parts.join(' · ');
  });

  const canvasLabel = computed(() => {
    void version.value;
    const g = game.value;
    const where = g.won
      ? 'The penguin reached the far bank.'
      : g.position === BANK
        ? 'The penguin is on the start bank.'
        : 'The penguin is on the ice.';
    return `Ice floe of ${props.board.pieces.length} pieces. ${where} Arrow keys choose a piece, Enter steps onto it, M mends one of its cracks.`;
  });

  // Per-state values the frame reads, computed once per change.
  function snapshot() {
    const g = game.value;
    const label = sinking ? sinking.label : g.label;
    const position = sinking ? sinking.position : g.position;
    const n = g.round.n;
    const stab = new Float64Array(n);
    for (let i = 0; i < n; i++) stab[i] = stability(g.round, label, i);
    const targets = new Set();
    if (phase.value === 'play') {
      for (let i = 0; i < n; i++) if (canStep(g.round, label, position, i)) targets.add(i);
    }
    return { label, position, stab, targets };
  }
  let state = null;

  function refresh() {
    version.value += 1;
    state = snapshot();
    draw();
  }

  function readTones() {
    const css = root.value ? getComputedStyle(root.value) : null;
    const core = css?.getPropertyValue('--surface-card').trim();
    const edge = css?.getPropertyValue('--text-on-dark').trim();
    tones = { core: core || DEFAULT_MARK_TONES.core, edge: edge || DEFAULT_MARK_TONES.edge };
  }

  function measure() {
    const el = frame.value;
    const c = canvas.value;
    if (!el || !c) return;
    const width = Math.min(el.clientWidth, MAX_WIDTH_PX);
    if (width <= 0) return;
    const l = layoutBoard(props.board, game.value.round.rules, width);
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(l.width * dpr);
    c.height = Math.round(l.height * dpr);
    c.style.width = `${l.width}px`;
    c.style.height = `${l.height}px`;
    layout.value = l;
    draw();
  }

  function draw(now = performance.now()) {
    const c = canvas.value;
    const l = layout.value;
    if (!c || !l || !state) return;
    const ctx = c.getContext('2d');
    const dpr = c.width / l.width;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let reveal = 1;
    let snowball = null;
    let penguinAlpha = 1;
    let penguinScale = 1;
    if (anim && anim.kind === 'opening') {
      const t = now - anim.t0;
      snowball = Math.min(1, t / DROP_MS);
      reveal = t < DROP_MS ? 0 : Math.min(1, (t - DROP_MS) / SPREAD_MS);
    } else if (anim && anim.kind === 'sink') {
      const t = Math.min(1, (now - anim.t0) / SINK_MS);
      penguinAlpha = 1 - t;
      penguinScale = 1 - 0.5 * t;
    }
    const holding = press && press.edge >= 0 && !press.moved && !press.done;
    const keyEdge = mendMode ? mendMode.edges[mendMode.index] : -1;
    drawFrame(ctx, {
      board: props.board,
      layout: l,
      label: state.label,
      position: state.position,
      stability: (i) => state.stab[i],
      targets: state.targets,
      tones,
      reveal,
      snowball,
      holdEdge: holding ? press.edge : keyEdge,
      holdProgress: holding ? Math.min(1, (now - press.t0) / HOLD_MS) : 0,
      holdPoint: holding ? { x: press.x, y: press.y } : null,
      cursor: focused && keyboardFocus && phase.value === 'play' ? cursor : -1,
      penguinAlpha,
      penguinScale,
      textures: textures.value,
    });
  }

  function loop(now) {
    raf = 0;
    if (anim) {
      const length = anim.kind === 'opening' ? DROP_MS + SPREAD_MS : SINK_MS;
      if (now - anim.t0 >= length) {
        const done = anim.done;
        anim = null;
        done();
      }
    }
    draw(now);
    if (anim || (press && press.edge >= 0 && !press.moved && !press.done))
      raf = requestAnimationFrame(loop);
  }

  function kick() {
    if (!raf) raf = requestAnimationFrame(loop);
  }

  // The snowball lands with a break, then cracks run out across the spread.
  // Silent until the player's first gesture (sound.js).
  function openingSounds() {
    playSound('break', DROP_MS / 1000);
    for (let k = 0; k < OPENING_CRACKS; k += 1)
      playSound('crack', (DROP_MS + ((k + 0.5) * SPREAD_MS) / OPENING_CRACKS) / 1000);
  }

  function animate(kind, done) {
    if (reducedMotion) {
      done();
      return;
    }
    anim = { kind, t0: performance.now(), done };
    kick();
  }

  function startRound({ opening }) {
    cancelAnimationFrame(raf);
    raf = 0;
    anim = null;
    if (press) clearTimeout(press.timer);
    press = null;
    sinking = null;
    mendMode = null;
    cursor = -1;
    applied = [];
    game.value = createGame(props.board, props.rules);
    message.value = '';
    if (opening) {
      phase.value = 'opening';
      refresh();
      if (!reducedMotion) openingSounds();
      animate('opening', () => {
        phase.value = 'play';
        refresh();
      });
    } else {
      phase.value = 'play';
      refresh();
    }
  }

  function restartRound() {
    startRound({ opening: false });
    emit('restart');
  }

  // Replay a move string on a fresh round: no sound, no animation, no events.
  // A page passes only moves it has checked; one that fails ends the replay.
  function replayFrom(text) {
    startRound({ opening: false });
    if (!text) return;
    let steps = [];
    try {
      steps = parseMoves(text);
    } catch {
      return;
    }
    const g = game.value;
    for (const { kind, id } of steps) {
      const res = kind === 'move' ? move(g, id) : mend(g, id);
      if (!res.ok) break;
      applied.push(`${kind === 'move' ? 'm' : 'e'}${id}`);
    }
    if (g.won) phase.value = 'won';
    refresh();
  }

  // ---------- one step, from a tap or a key ----------

  function stepOnto(piece) {
    const g = game.value;
    const before = { label: g.label, position: piece };
    const res = move(g, piece);
    if (!res.ok) {
      message.value = 'That piece is not next to the penguin.';
      return;
    }
    applied.push(`m${piece}`);
    if (res.sunk) {
      playSound('sink');
      emit('sink', { piece });
      sinking = before;
      phase.value = 'sinking';
      mendMode = null;
      refresh();
      animate('sink', () => {
        sinking = null;
        phase.value = 'play';
        message.value = 'The penguin sank. The level starts again.';
        refresh();
      });
      return;
    }
    playSound('move');
    emit('move', { piece, moves: g.moves });
    if (res.won) {
      playSound('win');
      phase.value = 'won';
      message.value = `You reached the far bank in ${movesText(g.moves)}.`;
      emit('win', { moves: g.moves, log: serializeMoves(g.log) });
    } else {
      message.value = `Stepped onto the next piece. ${movesText(g.moves)}.`;
    }
    refresh();
  }

  function mendEdge(edge) {
    const g = game.value;
    const res = mend(g, edge);
    if (!res.ok) return;
    applied.push(`e${edge}`);
    playSound('mend');
    // No chime was in the audio: C1's chime follows the mend when the ice now
    // holds the penguin.
    if (res.newlySupported) playSound('chime', 0.08);
    emit('mend', { edge, moves: g.moves, newlySupported: res.newlySupported });
    mendMode = null;
    if (res.won) {
      phase.value = 'won';
      message.value = `You reached the far bank in ${movesText(g.moves)}.`;
      emit('win', { moves: g.moves, log: serializeMoves(g.log) });
    } else {
      message.value = res.newlySupported
        ? `Mended a crack. That ice now holds the penguin. ${movesText(g.moves)}.`
        : `Mended a crack. ${movesText(g.moves)}.`;
    }
    refresh();
  }

  // ---------- pointer: tap to move, hold a crack to mend ----------

  function localPoint(ev) {
    const rect = canvas.value.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  // A hold mends when its timer fires, not from the animation frame: a frame
  // can come late on a loaded or backgrounded page, and the release must not
  // then read a long hold as a tap. The frame loop only draws the ring.
  function holdFires() {
    if (!press || press.edge < 0 || press.moved || press.done) return;
    press.done = true;
    clearTimeout(press.timer);
    mendEdge(press.edge);
  }

  function onPointerDown(ev) {
    wakeSound();
    if (phase.value !== 'play' || !layout.value) return;
    if (ev.button !== undefined && ev.button > 0) return;
    const { x, y } = localPoint(ev);
    try {
      canvas.value.setPointerCapture(ev.pointerId);
    } catch {
      // A synthetic pointer may not be capturable; the press still works.
    }
    mendMode = null;
    keyboardFocus = false;
    press = {
      id: ev.pointerId,
      x,
      y,
      t0: performance.now(),
      edge: edgeAt(layout.value, props.board, game.value.label, x, y),
      moved: false,
      done: false,
    };
    // The crack a hold would mend is drawn thick from the first frame.
    if (press.edge >= 0) {
      press.timer = setTimeout(holdFires, HOLD_MS);
      kick();
    }
  }

  function onPointerMove(ev) {
    if (!press || ev.pointerId !== press.id || press.moved) return;
    const { x, y } = localPoint(ev);
    if (Math.hypot(x - press.x, y - press.y) > SLOP_PX) {
      press.moved = true;
      clearTimeout(press.timer);
      draw();
    }
  }

  function onPointerUp(ev) {
    if (!press || ev.pointerId !== press.id) return;
    if (performance.now() - press.t0 >= HOLD_MS) holdFires();
    const p = press;
    press = null;
    clearTimeout(p.timer);
    if (!p.done && !p.moved) tapAt(p.x, p.y);
    else draw();
  }

  function onPointerLeave(ev) {
    // With pointer capture a leave does not end the press; without it, it does.
    if (press && ev.pointerId === press.id && !canvas.value.hasPointerCapture?.(ev.pointerId))
      cancelPress();
  }

  function cancelPress() {
    if (press) clearTimeout(press.timer);
    press = null;
    draw();
  }

  function tapAt(x, y) {
    const piece = tapTarget(layout.value, props.board, state.targets, x, y);
    if (piece >= 0) {
      cursor = piece;
      stepOnto(piece);
      return;
    }
    message.value =
      pieceAt(layout.value, props.board, x, y) >= 0
        ? 'That piece is not next to the penguin.'
        : 'Tap a piece of ice next to the penguin.';
    draw();
  }

  // ---------- keyboard: arrows choose, Enter steps, M mends ----------

  function describeCursor() {
    const g = game.value;
    const near = state.targets.has(cursor) ? 'Next to the penguin' : 'Not reachable';
    const holds = stability(g.round, g.label, cursor) >= 1 ? 'holds' : 'sinks';
    message.value = `${near}, ${holds}.`;
  }

  function initialCursor() {
    if (state.targets.size) return Math.min(...state.targets);
    const p = penguinPoint(layout.value, props.board, game.value.position);
    let best = 0;
    let bestD = Infinity;
    for (const piece of props.board.pieces) {
      const c = pieceCentrePx(layout.value, piece);
      const d = Math.hypot(c.x - p.x, c.y - p.y);
      if (d < bestD) {
        best = piece.id;
        bestD = d;
      }
    }
    return best;
  }

  function onFocus() {
    focused = true;
    keyboardFocus = !!canvas.value?.matches?.(':focus-visible');
    if (keyboardFocus && phase.value === 'play' && layout.value) {
      if (cursor < 0) cursor = initialCursor();
      describeCursor();
    }
    draw();
  }

  function onBlur() {
    focused = false;
    mendMode = null;
    draw();
  }

  function cracksOf(piece) {
    const label = game.value.label;
    return props.board.edges
      .filter((e) => (e.a === piece || e.b === piece) && label[e.a] !== label[e.b])
      .map((e) => e.id);
  }

  function onKeyDown(ev) {
    wakeSound();
    if (phase.value !== 'play' || !layout.value) return;
    keyboardFocus = true;
    if (cursor < 0) cursor = initialCursor();
    const key = ev.key;
    if (mendMode) {
      if (key in ARROWS) {
        const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
        const n = mendMode.edges.length;
        mendMode.index = (mendMode.index + step + n) % n;
        message.value = `Mend: crack ${mendMode.index + 1} of ${n}. Enter mends it, Escape leaves.`;
      } else if (key === 'Enter' || key === ' ') {
        mendEdge(mendMode.edges[mendMode.index]);
      } else if (key === 'Escape') {
        mendMode = null;
        describeCursor();
        // Consumed here: a container that closes on Escape (the console's
        // AspSplitPane, #15476) must not also close.
        ev.stopPropagation();
      } else {
        return;
      }
      ev.preventDefault();
      draw();
      return;
    }
    if (key in ARROWS) {
      const next = pieceInDirection(layout.value, props.board, cursor, key);
      if (next >= 0) cursor = next;
      describeCursor();
    } else if (key === 'Enter' || key === ' ') {
      if (state.targets.has(cursor)) stepOnto(cursor);
      else message.value = 'That piece is not next to the penguin.';
    } else if (key === 'm' || key === 'M') {
      const edges = cracksOf(cursor);
      if (!edges.length) {
        message.value = 'This piece has no crack to mend.';
      } else {
        mendMode = { edges, index: 0 };
        message.value = `Mend: crack 1 of ${edges.length}. Arrows choose, Enter mends it, Escape leaves.`;
      }
    } else {
      return;
    }
    ev.preventDefault();
    draw();
  }

  watch(
    () => [props.board, props.rules],
    () => {
      // A new board with moves already on it (Back, in the console) replays
      // them; the commands watcher then finds them applied.
      if (props.commands) replayFrom(props.commands);
      else startRound({ opening: true });
      measure();
    }
  );

  watch(
    () => props.commands,
    (text) => {
      if (text === null || text === applied.join(',')) return;
      replayFrom(text);
    }
  );

  watch(look, loadTextures);
  watch([look, phase], syncAmbient);

  function onMotionChange(e) {
    reducedMotion = e.matches;
  }

  onMounted(() => {
    motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    reducedMotion = prefersReducedMotion();
    motionQuery?.addEventListener?.('change', onMotionChange);
    readTones();
    state = snapshot();
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => measure());
      resizeObserver.observe(frame.value);
    }
    if (props.commands) replayFrom(props.commands);
    else startRound({ opening: true });
    loadTextures();
    syncAmbient();
    document.addEventListener('visibilitychange', syncAmbient);
  });

  onBeforeUnmount(() => {
    leaving = true;
    syncAmbient();
    document.removeEventListener('visibilitychange', syncAmbient);
    cancelAnimationFrame(raf);
    if (press) clearTimeout(press.timer);
    resizeObserver?.disconnect();
    motionQuery?.removeEventListener?.('change', onMotionChange);
  });

  // For the admin console (#15482): the live game and a fresh start.
  defineExpose({ game, restart: restartRound, toBoard: (x, y) => toBoard(layout.value, x, y) });
</script>

<style scoped>
  .ice-breaker-play {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    width: 100%;
  }

  /* On a narrow phone the two controls wrap together onto a second line,
     at the end; the round line is never broken (design ack c102790). */
  .ice-breaker-play__status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .ice-breaker-play__actions {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--space-sm);
    margin-left: auto;
  }

  .ice-breaker-play__moves {
    margin: 0;
    color: var(--text-body);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .ice-breaker-play__frame {
    display: flex;
    justify-content: center;
    width: 100%;
  }

  .ice-breaker-play__canvas {
    display: block;
    border-radius: 6px;
    /* A long press mends; it must neither scroll the page nor open a menu. */
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }

  /* The design system's focus ring, as on every Asp control. */
  .ice-breaker-play__canvas:focus-visible {
    outline: none;
    box-shadow: var(--shadow-focus);
  }

  .ice-breaker-play__message {
    margin: 0;
    min-height: 1.5em;
    color: var(--text-body);
  }

  .ice-breaker-play__win {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding: var(--space-md);
    border-radius: 6px;
    background: var(--surface-card);
    color: var(--text-on-dark);
  }

  .ice-breaker-play__win-text {
    margin: 0;
  }

  .ice-breaker-play__win-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }
</style>
