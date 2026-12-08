<template>
  <div class="christmas-play" data-test="christmas-play">
    <p v-if="loading" class="muted" data-test="christmas-loading">Loading the cards…</p>
    <p v-else-if="loadFailed" role="alert" data-test="christmas-load-error">
      Couldn't load the cards.
      <AspButton variant="link" @click="load">Try again</AspButton>
    </p>

    <!-- The end: the whole sentence, then the seven cards as pictures only.
         Each thumbnail has its own dark frame (isolation), so the section may
         fade in as a whole without bringing back the picture's black ground. -->
    <section v-else-if="state.done" class="finale" :class="{ 'fade-in': finaleFade }" data-test="christmas-finale">
      <h2 ref="top" tabindex="-1" class="sentence" data-test="christmas-sentence">{{ state.sentence }}</h2>
      <ul class="thumbs" aria-label="The seven cards">
        <li v-for="card in state.cards" :key="card.number" class="thumb">
          <img
            v-if="thumbs[card.number]"
            :src="thumbs[card.number]"
            :alt="`Card ${card.number}`"
            :width="card.width || undefined"
            :height="card.height || undefined"
            data-test="christmas-thumb"
          />
        </li>
      </ul>
    </section>

    <section v-else class="card" :class="{ 'fade-out': cardFadeOut }" data-test="christmas-card">
      <h2 ref="top" tabindex="-1" class="card-line" data-test="christmas-card-line">
        Card {{ state.current }} of {{ state.total }}
      </h2>

      <p v-if="state.card.open && !state.card.ready && !layers.length" class="muted" data-test="christmas-not-ready">
        <!-- #13677: only the admin has Control, so only the admin is sent there. -->
        <template v-if="canControl">This card isn't set up yet. Add its picture and its word on Control.</template>
        <template v-else>This card isn't ready yet.</template>
      </p>
      <!-- #12780 (design c79778, c79810): one dark box in both themes for a
           picture and for a locked card. Every layer sits directly in the
           isolated box, so each inverted picture screens onto the card
           colour; a fade runs on each layer itself, never on a wrapper. -->
      <div
        v-else
        ref="box"
        class="picture-box"
        :style="{ aspectRatio: aspect, maxHeight: pictureMax ? `${pictureMax}px` : null, maxWidth: boxMaxWidth }"
      >
        <template v-for="layer in layers" :key="layer.id">
          <img
            v-if="layer.kind === 'picture'"
            class="layer"
            :class="layer.phase"
            :src="layer.url"
            :alt="layer.phase.startsWith('leave') ? '' : `Card ${layer.number}`"
            :data-test="layer.phase.startsWith('leave') ? 'christmas-picture-leaving' : 'christmas-picture'"
          />
          <!-- Before its opening time the card shows when it opens and a
               countdown on the server's clock, never its picture. -->
          <div v-else-if="layer.kind === 'opens'" class="layer opens" :class="layer.phase" data-test="christmas-opens">
            <p class="opens-line" data-test="christmas-opens-at">Opens on {{ opensLabel }}</p>
            <p class="countdown" role="timer" aria-live="off" data-test="christmas-countdown">{{ countdown }}</p>
          </div>
          <p v-else-if="layer.kind === 'failed'" class="layer box-note" :class="layer.phase">Couldn't load the picture.</p>
          <p v-else class="layer box-note" :class="layer.phase">Loading the picture…</p>
        </template>
        <div v-if="pieces.length" class="confetti" aria-hidden="true" data-test="christmas-confetti">
          <i v-for="piece in pieces" :key="piece.id" :style="piece.style" />
        </div>
      </div>

      <form v-if="state.card.open && state.card.ready" ref="controls" class="answer" novalidate @submit.prevent="submit">
        <div class="answer-row">
          <AspInput
            ref="field"
            v-model="word"
            label="Your word"
            maxlength="20"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            :disabled="moving"
            data-test="christmas-word"
          />
          <AspButton type="submit" :loading="checking" :disabled="checking || moving" data-test="christmas-try">Try</AspButton>
        </div>
      </form>
      <!-- Outside the part that swaps, so it exists before its text is set,
           survives the swap, and shows under a locked card too. -->
      <p ref="status" role="status" class="status" data-test="christmas-status">{{ status }}</p>
      <!-- #13666 (design ack c86584 1): when the next card opens, under an
           open card, below the status line and outside fit(), so Try stays
           on the first screen and a message never pushes this down. Not
           under a locked card (it has its own countdown) and not during a
           right word's sequence, where it would still name the old card. -->
      <p v-if="nextShown" class="next-card muted" data-test="christmas-next">
        <template v-if="nextRemaining > 0">
          Card {{ state.current + 1 }} opens on {{ nextLabel }}, in
          <span class="next-countdown" role="timer" aria-live="off" data-test="christmas-next-countdown">{{ nextCountdown }}</span>
        </template>
        <template v-else>Card {{ state.current + 1 }} has opened.</template>
      </p>
    </section>
  </div>
</template>

<script>
// system_3 #12582: Play. The server decides everything: which card is current,
// whether a word is right, and whether a picture may be fetched. This view
// never holds a word. Design ack c78601: a right word moves focus to the new
// card's top line (not the field, so a phone keyboard doesn't cover the new
// picture); a wrong word keeps the text, selected; a failed check is not a
// wrong word; the picture fits the first screen with its Try button.
//
// #12780 (design c79778, c79810): a right word disables the field, says
// "Right! On to card N." and drops confetti over the solved picture while the
// next card is fetched. The solved picture stays for at least 0.8s and until
// the next one has loaded (at most 3s), then the two cross-fade over 1.2s, each
// <img> fading itself. Focus then goes to the new card's top line. After card
// 7 the page fades into the final screen, with no message. Under
// prefers-reduced-motion there is no confetti and no fade: an instant swap.
import { AspButton, AspInput } from '@aspirant/design-system';
import { useChristmas } from '@/composables/useChristmas.js';
import { berlinLabel, countdownText } from '@/utils/christmasTime.js';

const WRONG = 'Not this one. Try again.';
const FAILED = "Couldn't check that. Try again.";
const HOLD_MS = 800; // the solved picture stays at least this long
const WAIT_MS = 3000; // ...and waits at most this long for the next one
const FADE_MS = 1200;
const CONFETTI_MS = 1600;
const INKS = ['--text-heading-card', '--chart-series-3-text-on-dark', '--chart-series-2-text-on-dark', '--text-on-dark'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const calm = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// Two frames: the entering layer is painted at opacity 0 before it changes.
const twoFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

// A picture's blob URL once the browser has decoded it, so the fade starts
// on a drawn picture; null stays null.
async function decoded(url) {
  if (!url) return null;
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {});
  return url;
}

let nextLayerId = 1;

export default {
  name: 'ChristmasPlay',
  components: { AspButton, AspInput },
  props: {
    // The reader has Control (the admin). Off by default, so a Play that is
    // not told never points its reader to a section they do not have.
    canControl: { type: Boolean, default: false },
  },
  setup() {
    return { api: useChristmas() };
  },
  data() {
    return {
      loading: true,
      loadFailed: false,
      state: null,
      word: '',
      status: '',
      checking: false,
      // A right word's sequence is running: the field and Try are disabled.
      moving: false,
      // What the box shows, oldest first: { id, kind: picture|opens|loading|failed, url, number, phase }.
      layers: [],
      pieces: [],
      cardFadeOut: false,
      finaleFade: false,
      pictureMax: null,
      thumbs: {},
      // The server's clock minus this browser's, from the last load: the
      // countdown runs on the server's time, which alone opens a card.
      skew: 0,
      remaining: 0,
      ticker: null,
      lastLoad: 0,
      // The next card's countdown (#13666): ms left, on the same clock.
      nextRemaining: 0,
      nextTicker: null,
    };
  },
  computed: {
    opensLabel() {
      const at = this.state?.card?.opens_at;
      return at ? berlinLabel(at) : '';
    },
    // The next card's opening time, while an open card is in play and no
    // right word's sequence is running (#13666, design ack c86584 1).
    nextShown() {
      const s = this.state;
      return Boolean(s && !s.done && s.card?.open && s.next_opens_at && !this.moving);
    },
    nextLabel() {
      return this.state?.next_opens_at ? berlinLabel(this.state.next_opens_at) : '';
    },
    nextCountdown() {
      return countdownText(this.nextRemaining);
    },
    // At zero, until the server answers: "Opening…", never "00:00:00".
    countdown() {
      return this.remaining <= 0 ? 'Opening…' : countdownText(this.remaining);
    },
    aspect() {
      const c = this.state?.card;
      return c && c.width && c.height ? `${c.width} / ${c.height}` : '4 / 3';
    },
    // The box keeps the picture's ratio when the height cap binds, so the
    // width shrinks with it rather than letterboxing a full-width box.
    boxMaxWidth() {
      const c = this.state?.card;
      if (!this.pictureMax || !c || !c.width || !c.height) return null;
      return `${Math.floor((this.pictureMax * c.width) / c.height)}px`;
    },
  },
  async mounted() {
    window.addEventListener('resize', this.fit);
    await this.load();
  },
  beforeUnmount() {
    window.removeEventListener('resize', this.fit);
    this.stopTicker();
    this.layers.forEach((l) => l.url && URL.revokeObjectURL(l.url));
    this.layers = [];
    this.releaseThumbs();
  },
  methods: {
    releaseThumbs() {
      Object.values(this.thumbs).forEach((u) => URL.revokeObjectURL(u));
      this.thumbs = {};
    },
    stopTicker() {
      if (this.ticker) clearInterval(this.ticker);
      this.ticker = null;
      if (this.nextTicker) clearInterval(this.nextTicker);
      this.nextTicker = null;
    },
    // The next card's countdown. At zero it stops and the line says the card
    // has opened: nothing on this page changes then, so nothing is fetched.
    startNextTicker() {
      if (this.nextTicker) clearInterval(this.nextTicker);
      this.nextTicker = null;
      const at = this.state && !this.state.done && this.state.card?.open ? this.state.next_opens_at : null;
      if (!at) return;
      const opensAt = Date.parse(at);
      const tick = () => {
        this.nextRemaining = opensAt - (Date.now() + this.skew);
        if (this.nextRemaining <= 0 && this.nextTicker) {
          clearInterval(this.nextTicker);
          this.nextTicker = null;
        }
      };
      tick();
      if (this.nextRemaining > 0) this.nextTicker = setInterval(tick, 1000);
    },
    // Counts down to the current card's opening each second; at zero it asks
    // the server again, which decides whether the card is open.
    startTicker() {
      this.stopTicker();
      const opensAt = Date.parse(this.state.card.opens_at);
      const tick = () => {
        this.remaining = opensAt - (Date.now() + this.skew);
        // At most one reload every 2s, should the server not agree yet.
        if (this.remaining <= 0 && Date.now() - this.lastLoad >= 2000) {
          this.stopTicker();
          this.load({ opening: true });
        }
      };
      this.ticker = setInterval(tick, 1000);
      tick();
    },
    // The server's state, and what the box should show for it.
    async fetchState() {
      this.lastLoad = Date.now();
      const { data, error } = await this.api.play();
      if (error) return null;
      if (data.now) this.skew = Date.parse(data.now) - Date.now();
      return data;
    },
    layerFor(data, url, failed) {
      const card = data.card;
      const base = { id: nextLayerId++, number: data.current, url: null, phase: 'shown' };
      if (!card.open) return { ...base, kind: 'opens' };
      if (!card.ready) return null;
      if (url) return { ...base, kind: 'picture', url };
      return { ...base, kind: failed ? 'failed' : 'loading' };
    },
    async thumbsOf(data) {
      const urls = {};
      await Promise.all(
        data.cards.map(async (c) => {
          const url = await this.api.playPicture(c.number);
          if (url) urls[c.number] = url;
        }),
      );
      return urls;
    },
    // Show `data` at once (a first load, a reload, or reduced motion).
    async show(data, { url = null, thumbs = null, pending = null } = {}) {
      this.stopTicker();
      this.layers.forEach((l) => l.url && URL.revokeObjectURL(l.url));
      this.releaseThumbs();
      this.state = data;
      this.layers = [];
      if (data.done) {
        this.thumbs = thumbs || (await this.thumbsOf(data));
      } else {
        if (data.card.open && data.card.ready && !url) url = await (pending || this.api.playPicture(data.current));
        const layer = this.layerFor(data, url, !url);
        this.layers = layer ? [layer] : [];
        if (!data.card.open) this.startTicker();
        this.startNextTicker();
      }
      await this.$nextTick();
      this.fit();
    },
    // Cross-fade from what the box shows to `data`'s card: the new layer
    // fades in while every old one fades out, each on its own element.
    async fadeTo(data, url, pictureFailed, pending = null) {
      this.stopTicker();
      const fresh = this.layerFor(data, url, pictureFailed);
      if (!fresh) return this.show(data, { url, pending });
      fresh.phase = 'enter';
      this.layers.forEach((l) => (l.phase = 'leave-from'));
      this.layers.push(fresh);
      // The reactive copy, not `fresh`: Vue wraps what is pushed, and the
      // comparisons below must find the same object in `this.layers`.
      const next = this.layers[this.layers.length - 1];
      // The box takes the new card's ratio as the fade starts.
      this.state = data;
      if (!data.card.open) this.startTicker();
      this.startNextTicker();
      await this.$nextTick();
      this.fit();
      await twoFrames();
      this.layers.forEach((l) => (l.phase = l === next ? 'shown' : 'leave'));
      await sleep(FADE_MS);
      this.layers.filter((l) => l !== next).forEach((l) => l.url && URL.revokeObjectURL(l.url));
      this.layers = this.layers.filter((l) => l === next);
      // A picture that was still loading when the fade began.
      if (next.kind === 'loading') this.pictureArrives(next, data, pending);
    },
    // The picture that missed the 3s cap: the same fetch, not a second one.
    async pictureArrives(layer, data, pending) {
      const url = await (pending || this.api.playPicture(data.current));
      // By number: `this.state` is Vue's reactive copy, never `data` itself.
      if (this.state.done || this.state.current !== data.current || !this.layers.includes(layer)) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      Object.assign(layer, url ? { kind: 'picture', url } : { kind: 'failed' });
    },
    async load({ opening = false } = {}) {
      this.loading = !this.state;
      this.loadFailed = false;
      this.stopTicker();
      const data = await this.fetchState();
      this.loading = false;
      if (!data) {
        this.loadFailed = true;
        return false;
      }
      // A locked card that has opened while the page is open fades from its
      // countdown to its picture, with no confetti and no message.
      const sameCard = opening && !data.done && this.state && !this.state.done && data.current === this.state.current;
      if (sameCard && data.card.open && data.card.ready && !calm()) {
        const url = await this.api.playPicture(data.current);
        await this.fadeTo(data, url, !url);
        return true;
      }
      await this.show(data);
      return true;
    },
    // The picture's height cap: what is left of the viewport once the box's
    // own top and the field, Try and the status line under it are counted, so
    // Try's bottom is on the first screen (design ack 3: measure the pixel).
    fit() {
      const box = this.$refs.box;
      if (!box) return;
      const top = box.getBoundingClientRect().top + window.scrollY;
      const below = (this.$refs.controls?.getBoundingClientRect().height || 0) + (this.$refs.status?.getBoundingClientRect().height || 0);
      const gap = 24;
      this.pictureMax = Math.max(160, Math.floor(window.innerHeight - top - below - gap));
    },
    // 40 to 60 pieces falling once from the box's top edge (design c79778 2).
    burst() {
      const box = this.$refs.box;
      const fall = (box?.clientHeight || 300) + 24;
      const count = 40 + Math.floor(Math.random() * 21);
      this.pieces = Array.from({ length: count }, (_, k) => ({
        id: `${Date.now()}-${k}`,
        style: {
          left: `${Math.random() * 100}%`,
          background: `var(${INKS[k % INKS.length]})`,
          '--fall': `${fall}px`,
          '--drift': `${Math.round((Math.random() - 0.5) * 60)}px`,
          '--spin': `${Math.round((Math.random() - 0.5) * 720)}deg`,
          animationDelay: `${Math.round(Math.random() * 200)}ms`,
        },
      }));
      setTimeout(() => (this.pieces = []), CONFETTI_MS + 250);
    },
    async focusTop() {
      await this.$nextTick();
      this.$refs.top?.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    },
    async submit() {
      if (this.checking || this.moving || !this.word.trim()) return;
      this.checking = true;
      this.status = '';
      const n = this.state.current;
      const total = this.state.total;
      const { data, error } = await this.api.answer(n, this.word);
      this.checking = false;
      if (error && error.status === 409) {
        // Another tab moved on, or Control moved the player back: show the
        // card the server says is current.
        await this.load();
        return;
      }
      if (error) {
        this.status = FAILED;
        return;
      }
      if (!data.correct) {
        this.status = WRONG;
        this.$refs.field?.focus();
        this.$refs.field?.select();
        return;
      }
      await this.rightWord(n, total);
    },
    async rightWord(n, total) {
      const started = Date.now();
      const still = calm();
      this.moving = true;
      // "On to card N" is true whether card N is open yet or not (§3.23).
      this.status = n < total ? `Right! On to card ${n + 1}.` : '';
      if (!still) this.burst();
      const next = await this.fetchState();
      if (!next) {
        // The word was right; only the next card failed to load.
        this.moving = false;
        this.word = '';
        this.loadFailed = true;
        return;
      }
      let url = null;
      let thumbs = null;
      let failed = false;
      let pending = null;
      if (next.done) {
        thumbs = await this.thumbsOf(next);
      } else if (next.card.open && next.card.ready) {
        // At most 3s from the right word, then on with the box's own state.
        const left = Math.max(0, WAIT_MS - (Date.now() - started));
        const fetched = this.api.playPicture(next.current).then(decoded);
        url = await Promise.race([fetched, sleep(left).then(() => undefined)]);
        if (url === undefined) {
          url = null;
          pending = fetched;
        } else {
          failed = !url;
        }
      }
      if (!still) await sleep(Math.max(0, HOLD_MS - (Date.now() - started)));
      this.word = '';
      if (still) {
        await this.show(next, { url, thumbs, pending });
      } else if (next.done) {
        // The page fades into the final screen: out, then in.
        this.cardFadeOut = true;
        await sleep(FADE_MS / 2);
        this.cardFadeOut = false;
        this.finaleFade = true;
        await this.show(next, { thumbs });
        setTimeout(() => (this.finaleFade = false), FADE_MS / 2);
      } else {
        await this.fadeTo(next, url, failed, pending);
      }
      this.moving = false;
      await this.focusTop();
    },
  },
};
</script>

<style scoped>
.muted {
  color: var(--text-muted);
}
.card-line {
  margin: 0 0 var(--space-sm);
  font-size: var(--text-lg);
}
.card-line:focus,
.sentence:focus {
  outline: none;
}
.card-line:focus-visible,
.sentence:focus-visible {
  outline: var(--focus-ring-width, 2px) solid var(--focus-ring-color);
  outline-offset: var(--focus-ring-offset, 2px);
}
/* #12780 (design c79778 3): the house's dark card is each picture's frame, in
   both themes. The picture is inverted on screen (the files stay ink on
   white) and screened onto the card colour, so its inverted black ground
   takes the card's colour and the lines look drawn on the card. `isolation`
   keeps the blend inside the box. */
.picture-box {
  position: relative;
  isolation: isolate;
  width: 100%;
  margin: 0 auto var(--space-sm);
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
}
/* Every layer sits directly in the box: nothing between an <img> and the
   isolated box may make a stacking context, or the blend would run against a
   transparent ground and a black rectangle would show during a fade (c79810). */
.layer {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 1;
  transition: opacity 1.2s var(--motion-ease-in-out);
}
.layer.enter,
.layer.leave {
  opacity: 0;
}
img.layer {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  filter: invert(1) hue-rotate(180deg);
  mix-blend-mode: screen;
}
.opens,
.box-note {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: var(--space-md);
  color: var(--text-on-dark);
}
.opens-line {
  margin: 0 0 var(--space-xs);
  font-size: var(--text-md);
}
.countdown {
  margin: 0;
  font-size: clamp(2rem, 9vw, 3.5rem);
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}
/* 40 to 60 pieces, once, from the box's top edge, inside the box only. */
.confetti {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.confetti i {
  position: absolute;
  top: -12px;
  width: 6px;
  height: 10px;
  border-radius: 1px;
  animation: confetti-fall 1.6s var(--motion-ease-in) both;
}
@keyframes confetti-fall {
  from {
    transform: translate(0, 0) rotate(0deg);
  }
  to {
    transform: translate(var(--drift), var(--fall)) rotate(var(--spin));
  }
}
.fade-out {
  animation: page-fade 0.6s var(--motion-ease-in-out) reverse both;
}
.fade-in {
  animation: page-fade 0.6s var(--motion-ease-in-out) both;
}
@keyframes page-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .layer {
    transition: none;
  }
  .confetti {
    display: none;
  }
  .fade-out,
  .fade-in {
    animation: none;
  }
}
.answer-row {
  display: flex;
  gap: var(--space-xs);
  align-items: flex-end;
}
.answer-row > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}
.status {
  min-height: 1.5em;
  margin: var(--space-xs) 0 0;
}
.next-card {
  margin: var(--space-xs) 0 0;
}
.next-countdown {
  font-variant-numeric: tabular-nums;
}
.finale {
  text-align: center;
}
.sentence {
  font-size: clamp(1.5rem, 5vw, 2.5rem);
  line-height: 1.25;
  margin: var(--space-xl) auto;
  max-width: 24ch;
}
.thumbs {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  justify-content: center;
}
/* The same dark frame as Play's box, one per thumbnail. */
.thumb {
  isolation: isolate;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  overflow: hidden;
}
.thumbs img {
  display: block;
  width: auto;
  height: 96px;
  filter: invert(1) hue-rotate(180deg);
  mix-blend-mode: screen;
}
</style>
