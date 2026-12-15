<template>
  <!-- The page takes the shell's gutter and the shared title y, as its sibling
       game and quiz pages do since #9599 (§3.121, §3.114); the cards keep their
       centred interiors (UX walk AG5, system_3 #10997). -->
  <div class="RBGuesser page">
    <ApplicationHeader title="RGB Guesser" back-to="/applications/quizzes" back-label="Quiz Center">
      <!-- The hub card's own description, written once (system_3 #12885, design ack c82681). -->
      <h2 class="page-subtitle" data-test="application-subtitle">Test your colour perception skills</h2>
    </ApplicationHeader>
    <p class="how-to" data-test="rgb-how-to">
      Match the target colour with the R, G and B sliders. After each guess, every channel says
      higher or lower. You have 10 guesses.
    </p>

    <!-- Target Color Card -->
    <div class="target-card">
      <div class="target-label">Target</div>
      <div
        class="color-circle target-circle"
        :style="{ backgroundColor: `rgb(${r}, ${g}, ${b})` }"
      ></div>
    </div>

    <!-- Game Controls -->
    <div v-if="!gameOver" class="controls-card">
      <p class="guesses-remaining">Guesses remaining: {{ remainingGuesses }}</p>
      <div class="color-inputs-container">
        <div class="color-input">
          <label for="r-slider">R:</label>
          <input id="r-slider" type="range" min="0" max="255" v-model="temp_r" />
          <!-- The clamp moved from @input to the update handler, and that is a
               behaviour fix, not a style choice. On a native <input>, v-model
               writes the new value BEFORE a sibling @input handler runs, so
               validateInput clamped the value just typed. On a component,
               AspInput binds $attrs (the caller's @input) ahead of its own
               internal @input, so a caller-side @input would fire FIRST and
               clamp the PREVIOUS value — after which the new, unclamped one
               would land. Assigning and clamping in one handler restores the
               original order. The paired range slider stays native: `range` is
               out of AspInput's contract by the §3.85 ruling. -->
          <div class="channel-field">
            <AspInput
              type="number"
              min="0"
              max="255"
              :model-value="temp_r"
              @update:model-value="setChannel('temp_r', $event)"
            />
          </div>
          <span class="hint">{{ hints.r }}</span>
        </div>
        <div class="color-input">
          <label for="g-slider">G:</label>
          <input id="g-slider" type="range" min="0" max="255" v-model="temp_g" />
          <div class="channel-field">
            <AspInput
              type="number"
              min="0"
              max="255"
              :model-value="temp_g"
              @update:model-value="setChannel('temp_g', $event)"
            />
          </div>
          <span class="hint">{{ hints.g }}</span>
        </div>
        <div class="color-input">
          <label for="b-slider">B:</label>
          <input id="b-slider" type="range" min="0" max="255" v-model="temp_b" />
          <div class="channel-field">
            <AspInput
              type="number"
              min="0"
              max="255"
              :model-value="temp_b"
              @update:model-value="setChannel('temp_b', $event)"
            />
          </div>
          <span class="hint">{{ hints.b }}</span>
        </div>
      </div>
      <div class="guess-button-row">
        <AspButton variant="primary" size="lg" @click="submitColor">Guess!</AspButton>
      </div>
    </div>

    <!-- Game Over -->
    <div v-else class="game-over-card">
      <h2 v-if="isWinner" class="winner">Congratulations! You guessed the correct color!</h2>
      <h2 v-else class="loser">Game over! The mix was:</h2>
      <p>Red: {{ r }}</p>
      <p>Green: {{ g }}</p>
      <p>Blue: {{ b }}</p>
    </div>

    <!-- Guess History -->
    <!-- Only the guesses made. Ten hidden placeholder slots used to keep their
         space, which left ~900px of blank page under the game on a phone. With no
         guess yet there is no box at all: its empty padding ended the page 24px
         past the game (system_3 #12885). -->
    <div v-if="guesses.length" class="guess-history">
      <div v-for="(guess, index) in guesses" :key="index" class="guess-item">
        <p class="guess-number">Guess {{ index + 1 }}</p>
        <div
          class="color-circle guess-circle"
          :style="{ backgroundColor: `rgb(${guess.r}, ${guess.g}, ${guess.b})` }"
        ></div>
        <p class="guess-rgb">RGB({{ guess.r }}, {{ guess.g }}, {{ guess.b }})</p>
      </div>
    </div>

    <!-- Debug -->
    <div v-if="debugMode" class="debug-info">
      <h3>Debug Info:</h3>
      <p>Last Generated Date: {{ debug.lastGeneratedDate }}</p>
      <p>Stored Seed: {{ debug.storedSeed }}</p>
      <p>New Seed Generated: {{ debug.newSeed }}</p>
      <p>RGB: {{ r }}, {{ g }}, {{ b }}</p>
      <p>Is Winner: {{ isWinner }}</p>
      <p>Is Loser: {{ !isWinner && gameOver }}</p>
      <AspButton variant="secondary" @click="resetGame">Reset Game</AspButton>
    </div>
  </div>
</template>

<script>
  import { AspButton, AspInput } from '@aspirant/design-system';
  import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
  import { defineComponent } from 'vue';

  import { debugMode, toggleDebugMode } from '../../global_state_manager.js';

  export default defineComponent({
    name: 'GameRBGuesser',
    components: { ApplicationHeader, AspButton, AspInput },
    data() {
      return {
        debugMode,
        seed: 0,
        r: 0,
        g: 0,
        b: 0,
        temp_r: 0,
        temp_g: 0,
        temp_b: 0,
        guesses: [],
        remainingGuesses: 10,
        gameOver: false,
        isWinner: false,
        hints: {
          r: '',
          g: '',
          b: '',
        },
        debug: {
          lastGeneratedDate: '',
          storedSeed: '',
          newSeed: false,
        },
      };
    },
    created() {
      this.initializeGame();
    },
    methods: {
      // Assign, then clamp — the order a native v-model gave us for free.
      // parseFloat-then-keep-the-original is Vue's own `looseToNumber`, the
      // semantics `v-model.number` applied here before the swap; a component's
      // `.number` modifier is passed down as `modelModifiers` and coerces
      // nothing on its own, and AspInput emits `event.target.value`, a string
      // even for type="number".
      setChannel(color, value) {
        const parsed = parseFloat(value);
        this[color] = Number.isNaN(parsed) ? value : parsed;
        this.validateInput(color);
      },
      validateInput(color) {
        if (this[color] < 0) this[color] = 0;
        if (this[color] > 255) this[color] = 255;
        this[color] = Math.round(this[color]);
      },
      initializeGame() {
        const existing_seed = JSON.parse(localStorage.getItem('rgbGuesserSeed'));
        this.seed = this.getDateSeed(new Date());

        if (existing_seed === this.seed) {
          this.debug.storedSeed = this.seed;
          this.generateRGB(this.seed);
          console.log('No new seed, game initialized with seed:', this.seed);
          console.log('RGB values:', this.r, this.g, this.b);
          this.gameOver = JSON.parse(localStorage.getItem('gameOver'));
          this.isWinner = JSON.parse(localStorage.getItem('isWinner'));
        } else {
          this.debug.newSeed = true;
          this.generateRGB(this.seed);
          localStorage.setItem('rgbGuesserSeed', this.seed);
          console.log('Game initialized with new seed:', this.seed);
          console.log('RGB values:', this.r, this.g, this.b);
          this.gameOver = false;
          this.isWinner = false;
        }
      },
      getDateSeed(date) {
        const year = date.getFullYear();
        const month = date.getMonth() + 1; // getMonth() returns 0-11
        const day = date.getDate();
        return year + month + day;
      },

      seededRandom(seed) {
        const x = Math.sin(seed) * 10000;
        return x - Math.floor(x);
      },

      getRandomInt(seed, min, max) {
        const rnd = this.seededRandom(seed);
        return Math.floor(rnd * (max - min + 1)) + min;
      },

      generateRGB(seed) {
        const r = this.getRandomInt(seed, 0, 255);
        const g = this.getRandomInt(seed + 1, 0, 255);
        const b = this.getRandomInt(seed + 2, 0, 255);
        this.r = r;
        this.g = g;
        this.b = b;
      },

      getColorForDate(date) {
        const seed = getDateSeed(date);
        return generateRGB(seed);
      },
      submitColor() {
        this.guesses.push({
          r: this.temp_r,
          g: this.temp_g,
          b: this.temp_b,
        });

        this.remainingGuesses--;

        if (
          parseInt(this.temp_r) === this.r &&
          parseInt(this.temp_g) === this.g &&
          parseInt(this.temp_b) === this.b
        ) {
          this.isWinner = true;
          this.gameOver = true;
        } else if (this.remainingGuesses === 0) {
          this.gameOver = true;
        } else {
          this.provideHints();
        }
        localStorage.setItem('isWinner', this.isWinner);
        localStorage.setItem('gameOver', this.gameOver);
      },
      provideHints() {
        this.hints.r = this.getHint(this.temp_r, this.r);
        this.hints.g = this.getHint(this.temp_g, this.g);
        this.hints.b = this.getHint(this.temp_b, this.b);
      },
      getHint(guessValue, targetValue) {
        const diff = targetValue - parseInt(guessValue);
        if (diff === 0) return 'Correct!';
        if (Math.abs(diff) <= 10) return diff > 0 ? 'Slightly higher' : 'Slightly lower';
        return diff > 0 ? 'Higher' : 'Lower';
      },
      resetGame() {
        this.initializeGame();
        this.temp_r = 0;
        this.temp_g = 0;
        this.temp_b = 0;
        this.guesses = [];
        this.remainingGuesses = 10;
        this.gameOver = false;
        this.isWinner = false;
        this.hints = { r: '', g: '', b: '' };
        localStorage.setItem('isWinner', this.isWinner);
        localStorage.setItem('gameOver', this.gameOver);
      },
    },
  });
</script>

<style scoped>
  /* No padding and no centring of its own: the gutter is the shell's
     (#9192, #9599). A reading-width cap on the column, never a centring
     margin. */
  .RBGuesser {
    max-width: 600px;
  }

  /* The page ends where its last card ends; the shell's gutter is the only
     space after it (helpers/pageGutter.ts). Before the first guess that card is
     the controls card, whose margin would otherwise add 32px of blank page
     (system_3 #12885). */
  .RBGuesser > :last-child {
    margin-bottom: 0;
  }

  p {
    margin: var(--space-sm) 0;
    text-align: center;
    color: var(--text-on-light);
  }

  /* How to play: page text, so it starts at the gutter like the title. */
  .how-to {
    margin: 0 0 var(--space-lg);
    text-align: start;
  }

  /* Target Card */
  .target-card {
    text-align: center;
    background: var(--surface-card);
    border: 2px solid var(--border-card);
    border-radius: var(--radius-xl);
    padding: var(--space-lg);
    margin-bottom: var(--space-xl);
  }

  .target-label {
    color: var(--text-heading-card);
    font-size: var(--text-lg);
    font-weight: 600;
    margin-bottom: var(--space-sm);
  }

  .color-circle {
    border-radius: var(--radius-full);
    margin: var(--space-sm) auto;
    box-shadow: var(--shadow-sm);
  }

  .target-circle {
    width: 150px;
    height: 150px;
  }

  /* Controls Card */
  .controls-card {
    text-align: center;
    background: var(--surface-card);
    border: 2px solid var(--border-card);
    border-radius: var(--radius-xl);
    padding: var(--space-xl);
    margin-bottom: var(--space-xl);
  }

  .guesses-remaining {
    color: var(--text-on-dark);
    font-weight: 600;
    margin-bottom: var(--space-lg);
  }

  .color-inputs-container {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin-bottom: var(--space-lg);
  }

  .color-input {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }

  .color-input label {
    width: 20px;
    text-align: right;
    font-weight: bold;
    color: var(--text-on-dark);
    font-size: var(--text-sm);
  }

  .color-input input[type='range'] {
    flex-grow: 1;
    width: 200px;
    height: 8px;
    background: rgba(255, 255, 255, 0.3);
    border-radius: var(--radius-sm);
    outline: none;
    cursor: pointer;
    -webkit-appearance: none;
    appearance: none;
  }

  .color-input input[type='range']::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 20px;
    height: 20px;
    background: var(--text-on-dark);
    border-radius: var(--radius-full);
    cursor: pointer;
    box-shadow: var(--shadow-sm);
  }

  .color-input input[type='range']::-moz-range-thumb {
    width: 20px;
    height: 20px;
    background: var(--text-on-dark);
    border-radius: var(--radius-full);
    cursor: pointer;
    border: none;
    box-shadow: var(--shadow-sm);
  }

  /* Width and text alignment only — fill, border, radius and ink are the
     component's. `:deep` because a class on <AspInput> lands on the inner
     <input> (inheritAttrs is false there), which this file's data-v scope
     attribute does not reach, so the wrapper is the only thing a scoped rule
     can hold on to. */
  .channel-field {
    width: 60px;
  }

  .channel-field :deep(.field__input) {
    text-align: center;
  }

  .hint {
    width: 120px;
    font-style: italic;
    color: var(--text-hint);
    font-size: var(--text-xs);
  }

  /* #4327: the paint moved to AspButton; the centring did not — the
     control sits alone in its row and centres itself. */
  .guess-button-row {
    display: flex;
    justify-content: center;
  }

  /* Game Over Card */
  .game-over-card {
    background: var(--surface-card);
    border: 2px solid var(--border-card);
    border-radius: var(--radius-xl);
    padding: var(--space-xl);
    margin-bottom: var(--space-xl);
    text-align: center;
  }

  .game-over-card p {
    color: var(--text-on-dark);
  }

  .winner {
    color: var(--feedback-success);
    font-size: var(--text-xl);
  }

  .loser {
    color: var(--feedback-error);
    font-size: var(--text-xl);
  }

  /* Guess History */
  .guess-history {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    padding: var(--space-sm) 0;
    justify-content: center;
  }

  .guess-item {
    flex: 0 0 calc(20% - var(--space-sm));
    max-width: 120px;
    text-align: center;
    padding: var(--space-sm);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background-color: var(--surface-elevated);
  }

  .guess-number {
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-on-light);
  }

  .guess-rgb {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  .guess-circle {
    width: 80px;
    height: 80px;
  }

  /* Debug */
  .debug-info {
    margin-top: var(--space-xl);
    padding: var(--space-lg);
    background: var(--surface-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-lg);
  }


  /* Hide number spinners */
  input[type='number']::-webkit-outer-spin-button,
  input[type='number']::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  input[type='number'] {
    -moz-appearance: textfield;
    appearance: textfield;
  }

  /* Responsive */
  @media (max-width: 768px) {
    .how-to {
      margin-bottom: var(--space-md);
      font-size: var(--text-sm);
    }

    /* The target, the three channels and Guess! share one phone screen
       (system_3 #10997): tighter cards, and one row per channel. */
    .target-card {
      padding: var(--space-sm);
      margin-bottom: var(--space-md);
    }

    .target-label {
      margin-bottom: 0;
    }

    .target-circle {
      width: 100px;
      height: 100px;
    }

    .controls-card {
      padding: var(--space-md) var(--space-sm);
      margin-bottom: var(--space-md);
    }

    .guesses-remaining {
      margin: 0 0 var(--space-sm);
    }

    .color-inputs-container {
      gap: var(--space-xs);
      margin-bottom: var(--space-md);
    }

    /* Label, slider, number on one row; the hint takes a row of its own
       under them, and only once a guess has given one. */
    .color-input {
      display: grid;
      grid-template-columns: 1.5rem minmax(0, 1fr) 72px;
      align-items: center;
      column-gap: var(--space-sm);
      padding: var(--space-2xs) var(--space-sm);
      background-color: var(--surface-card-inner);
      border-radius: var(--radius-md);
    }

    .color-input label {
      width: auto;
      text-align: start;
      font-size: var(--text-base);
    }

    .color-input input[type='range'] {
      width: 100%;
      height: 40px;
      margin: 0;
    }

    .channel-field {
      width: 72px;
      margin: 0;
    }

    .hint {
      grid-column: 1 / -1;
      width: auto;
      text-align: center;
      font-size: var(--text-xs);
    }

    .hint:empty {
      display: none;
    }

    .guess-button {
      padding: var(--space-md) var(--space-xl);
      font-size: var(--text-lg);
    }

    .guess-history {
      gap: var(--space-xs);
    }

    .guess-item {
      flex: 0 0 calc(33.33% - var(--space-xs));
      padding: var(--space-xs);
    }

    .guess-circle {
      width: 60px;
      height: 60px;
    }
  }

  @media (max-width: 400px) {
    .guess-item {
      flex: 0 0 calc(50% - var(--space-sm));
    }

    .guess-circle {
      width: 50px;
      height: 50px;
    }
  }

  /* Touch devices */
  @media (hover: none) and (pointer: coarse) {
    .guess-button:hover {
      filter: none;
      transform: none;
    }

    .guess-button:active {
      filter: brightness(0.9);
      transform: scale(0.98);
    }

    input[type='range'] {
      height: 44px;
    }

    /* The 44px touch target, kept. AspInput publishes --asp-input-height as
       the per-call-site override, but declares it on its own root, so the
       override has to land there too — a wrapper declaration would be shadowed
       by the component's own. */
    .channel-field :deep(.field) {
      --asp-input-height: 44px;
    }
  }
</style>
