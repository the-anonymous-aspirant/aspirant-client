<template>
  <div class="sql-quiz page">
    <!-- The page title sits on the page, above the quiz panel, so it takes the
         shared gutter and title y (#9599, §3.121); the panel keeps its look. -->
    <ApplicationHeader title="Personality Test: SQL" back-to="/applications/quizzes" back-label="Quiz Center">
      <!-- The hub card's own description, written once (system_3 #12885, design ack c82681). -->
      <h2 class="page-subtitle" data-test="application-subtitle">Find out which SQL predicate you are</h2>
    </ApplicationHeader>
    <div class="quiz-container">
      <div v-if="!result">
        <div class="progress-bar">
          <div
            v-for="(question, qIndex) in questions"
            :key="qIndex"
            :class="[
              'progress-step',
              { active: qIndex === currentQuestionIndex, completed: answers[qIndex] !== null },
            ]"
            @click="jumpToQuestion(qIndex)"
          >
            {{ qIndex + 1 }}
          </div>
        </div>
        <h2>{{ currentQuestion.question }}</h2>
        <div v-for="(option, oIndex) in currentQuestion.options" :key="oIndex" class="option">
          <label>
            <input
              type="radio"
              :name="'question' + currentQuestionIndex"
              :value="JSON.stringify(option.vector)"
              v-model="answers[currentQuestionIndex]"
              @change="updateIntermediateResults"
            />
            {{ option.text }}
          </label>
        </div>
        <!-- A held primary names what enables it, directly beneath it (§3.114
             Decision 3; system_3 #15179, UX walk 12-29 AG:2). The pair takes
             the button's old margin, so the line sits under the button, not a
             margin away. -->
        <div class="quiz-next">
          <AspButton variant="primary" @click="nextQuestion" :disabled="!answers[currentQuestionIndex]">Next</AspButton>
          <p v-if="!answers[currentQuestionIndex]" class="quiz-held-note" data-test="sql-next-needs">Choose an answer to go on.</p>
        </div>
        <div v-if="debugMode" class="debug-info">
          <AspButton variant="primary" @click="calculateResult">Calculate Result</AspButton>
          <div v-if="intermediateResults">
            <h3>Current Scores:</h3>
            <ul>
              <li v-for="(score, index) in intermediateScores" :key="index">
                {{ personalities[index].name }}: {{ score }}
              </li>
            </ul>
            <p>Leading Personality: {{ leadingPersonality.name }}</p>
          </div>
        </div>
      </div>
      <div v-else>
        <h2>You are...</h2>
        <h1 class="sql-outcome">{{ result.type }}</h1>
        <h2>{{ result.name }}</h2>
        <p>{{ result.description }}</p>
        <blockquote>{{ result.motto }}</blockquote>
        <div class="chart-container">
          <canvas id="radarChart"></canvas>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
  import {
    Chart,
    RadarController,
    RadialLinearScale,
    LineElement,
    PointElement,
    Tooltip,
    Legend,
  } from 'chart.js';

  Chart.register(RadarController, RadialLinearScale, LineElement, PointElement, Tooltip, Legend);

  // Import your questions and personalities from your resource file
  import { questions, personalities } from '../../resources/games/gameSql.js';
  import { seriesColor, tokenColor } from '../../composables/chartSeries.js';
  import { debugMode } from '../../global_state_manager.js';
  import { AspButton } from '@aspirant/design-system';
  import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';

  export default {
    name: 'SqlPersonalityQuiz',
    components: {
      ApplicationHeader,
      AspButton,
    },
    data() {
      return {
        debugMode,
        questions: [],
        answers: [],
        currentQuestionIndex: 0,
        result: null,
        finalScores: [],
        intermediateScores: [],
        leadingPersonality: {},
        intermediateResults: true,
        personalities: [],
        chart: null,
      };
    },
    computed: {
      currentQuestion() {
        return this.questions[this.currentQuestionIndex];
      },
    },
    created() {
      this.questions = this.shuffleArray([...questions]);
      this.answers = Array(this.questions.length).fill(null);
      this.personalities = personalities;
    },
    methods: {
      shuffleArray(array) {
        for (let i = array.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
      },
      nextQuestion() {
        if (this.currentQuestionIndex < this.questions.length - 1) {
          this.currentQuestionIndex++;
        } else {
          this.calculateResult();
        }
      },
      jumpToQuestion(index) {
        if (index <= this.currentQuestionIndex || this.answers[index - 1] !== null) {
          this.currentQuestionIndex = index;
        }
      },
      calculateResult() {
        const totalVectors = this.answers.reduce((acc, curr) => {
          if (curr) {
            const vector = JSON.parse(curr);
            return acc.map((val, index) => val + vector[index]);
          }
          return acc;
        }, Array(this.personalities.length).fill(0));

        this.finalScores = totalVectors;
        const maxIndex = totalVectors.indexOf(Math.max(...totalVectors));
        this.result = this.personalities[maxIndex];

        this.$nextTick(() => {
          this.renderRadarChart();
        });
      },
      updateIntermediateResults() {
        const totalVectors = this.answers.reduce((acc, curr) => {
          if (curr) {
            const vector = JSON.parse(curr);
            return acc.map((val, index) => val + vector[index]);
          }
          return acc;
        }, Array(this.personalities.length).fill(0));

        this.intermediateScores = totalVectors;
        const maxIndex = totalVectors.indexOf(Math.max(...totalVectors));
        this.leadingPersonality = this.personalities[maxIndex];
      },
      renderRadarChart() {
        if (this.chart) {
          this.chart.destroy();
        }

        const ctx = document.getElementById('radarChart');
        if (!ctx) {
          console.error('Canvas element not found');
          return;
        }

        this.chart = new Chart(ctx, {
          type: 'radar',
          data: {
            labels: this.personalities.map((p) => p.type),
            datasets: [
              {
                label: 'Your Score',
                data: this.finalScores,
                backgroundColor: seriesColor(ctx, 2, { alpha: 0.2 }),
                borderColor: seriesColor(ctx, 2),
                borderWidth: 2,
                pointBackgroundColor: seriesColor(ctx, 2),
                pointBorderColor: tokenColor('--text-on-dark', '#ffffff'),
                pointHoverBackgroundColor: tokenColor('--text-on-dark', '#ffffff'),
                pointHoverBorderColor: seriesColor(ctx, 2),
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: true,
            plugins: {
              legend: {
                position: 'top',
                labels: { color: tokenColor('--text-on-dark', '#ffffff') },
              },
              tooltip: {
                callbacks: {
                  label: function (context) {
                    return `Score: ${context.raw}`;
                  },
                },
              },
            },
            scales: {
              r: {
                beginAtZero: true,
                // The chart sits on the dark house card (system_3 #14329): a
                // light grid and light labels, and no white chip behind a tick.
                grid: {
                  color: 'rgba(255, 255, 255, 0.15)',
                },
                angleLines: {
                  color: 'rgba(255, 255, 255, 0.15)',
                },
                ticks: {
                  stepSize: 1,
                  color: tokenColor('--text-on-dark', '#ffffff'),
                  showLabelBackdrop: false,
                },
                pointLabels: {
                  callback: (label, index) => {
                    // Create a multiline label with type and name
                    return [this.personalities[index].type, this.personalities[index].name];
                  },
                  color: tokenColor('--text-on-dark', '#ffffff'),
                  font: {
                    size: 12,
                  },
                  padding: 20, // Increase padding to accommodate two lines
                },
              },
            },
          },
        });
      },
    },
    // #5324: was `beforeDestroy`, the Vue 2 name Vue 3 never calls, so the
    // Chart.js instance was never destroyed and outlived the component.
    beforeUnmount() {
      if (this.chart) {
        this.chart.destroy();
      }
    },
  };
</script>

<style scoped>
  /* The gutter is the shell's (.page, #9501, §3.121). The panel keeps its
     800px cap at the gutter, not centred (§3.114). */
  /* The house card: dark in both themes, amber border, the question as its
     amber heading (system_3 #14329, UX walk AG.1, design ack c91835). Inner
     panels take the card's inner surface; text takes the card's light ink. */
  .quiz-container {
    max-width: 800px;
    margin: 0;
    padding: var(--space-lg);
    background-color: var(--surface-card);
    color: var(--text-on-dark);
    border: 2px solid var(--border-card);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-sm);
  }

  /* The result's heading, inside the panel, centred on the panel's own
     ground. The page title is ApplicationHeader's (system_3 #11000). */
  .quiz-container h1 {
    font-family: var(--font-family-base);
    color: var(--text-on-dark);
    margin-bottom: var(--space-lg);
    text-align: center;
  }

  h1.sql-outcome {
    color: var(--brand-primary);
  }

  .quiz-container h2 {
    margin-bottom: var(--space-md);
    color: var(--text-heading-card);
  }

  .quiz-container p {
    color: var(--text-on-dark);
  }

  .option {
    margin-bottom: var(--space-md);
    padding: var(--space-sm);
    border-radius: var(--radius-md);
    background-color: var(--surface-card-inner);
    border: 1px solid var(--border-card);
    cursor: pointer;
    transition: filter var(--transition-moderate), transform var(--transition-moderate);
  }

  .option:hover {
    filter: brightness(1.15);
    transform: translateY(-1px);
  }

  label {
    font-size: var(--text-base);
    color: var(--text-on-dark);
    display: block;
    cursor: pointer;
    padding-left: var(--space-lg);
    position: relative;
  }

  input[type='radio'] {
    margin-right: var(--space-sm);
  }

  /* The two quiz buttons are AspButtons (variant="primary"); DS owns their
     visuals and disabled state. Keep only the block-centre layout — this bare
     `button` selector reaches the AspButton root (it carries this component's
     scope attr), so it must stay visual-free to avoid overriding the DS style. */
  button {
    display: block;
    margin: var(--space-lg) auto;
  }

  /* On the quiz card, which is dark in both themes, so the card's own ink at
     the small size, as the egg hunt's card note has it (HuntEndForm.vue). */
  .quiz-next {
    margin: var(--space-lg) 0;
    text-align: center;
  }

  .quiz-next button {
    margin: 0 auto;
  }

  .quiz-held-note {
    margin: var(--space-sm) 0 0;
    font-size: var(--text-sm);
    color: var(--text-on-dark);
  }

  blockquote {
    font-style: italic;
    color: var(--text-muted);
    border-left: 5px solid var(--brand-primary);
    margin: var(--space-lg) 0;
    padding: var(--space-sm) var(--space-lg);
    background-color: var(--surface-card-inner);
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  }

  ul {
    list-style-type: none;
    padding: 0;
  }

  li {
    margin: var(--space-xs) 0;
    padding: var(--space-2xs) 0;
    border-bottom: 1px solid var(--border-divider-on-dark);
    color: var(--text-on-dark);
  }

  .progress-bar {
    display: flex;
    justify-content: center;
    gap: var(--space-sm);
    margin: var(--space-xl) 0;
    padding: var(--space-sm);
    background-color: var(--surface-card-inner);
    border-radius: var(--radius-2xl);
    box-shadow: var(--shadow-sm);
  }

  .progress-step {
    width: 30px;
    height: 30px;
    border-radius: var(--radius-full);
    /* --border-subtle is #cccccc in BOTH themes, a fixed light fill, so the
       numeral takes the fixed-surface ink, not the theme's: --text-on-light
       flips to #e0e0e0 in dark and read ~1.2:1 here (UX walk AG4, system_3
       #10996). Same pairing as the active and completed steps below. */
    background-color: var(--border-subtle);
    color: var(--text-on-fixed-light);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all var(--transition-moderate);
    font-size: var(--text-sm);
    font-weight: bold;
  }

  .progress-step.active {
    background-color: var(--brand-primary);
    color: var(--text-on-fixed-light);
    transform: scale(1.1);
  }

  /* An opaque, theme-fixed tint (the brand ramp is not overridden in dark), so
     the fixed-surface ink below holds in both themes. --brand-primary-alpha
     (#ffb300 at ~51%) composited over the card: rgb(252, 213, 122) on the
     light card but rgb(155, 116, 25) on the dark one, where #424242 measured
     2.35:1 (system_3 #10996). #ffe082 is within a few levels of the old light
     result. */
  .progress-step.completed {
    background-color: var(--brand-primary-200);
    color: var(--text-on-fixed-light);
  }

  .chart-container {
    display: flex;
    justify-content: center;
    align-items: center;
    position: relative;
    width: 100%;
    max-width: 600px;
    height: 400px;
    margin: var(--space-lg) auto;
    aspect-ratio: 1;
  }

  #radarChart {
    width: 100%;
    height: 100%;
  }

  .debug-info {
    margin-top: var(--space-xl);
    padding: var(--space-lg);
    background: var(--surface-card-inner);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-lg);
  }

  @media (max-width: 600px) {
    .quiz-container {
      padding: var(--space-md);
      margin: var(--space-sm);
    }

    .progress-step {
      width: 25px;
      height: 25px;
      font-size: var(--text-xs);
    }
  }

  @media (max-width: 768px) {
    .quiz-container {
      padding: var(--space-md) var(--space-sm);
      margin: 0;
    }

    .quiz-container h1 {
      font-size: var(--text-2xl);
      margin-bottom: var(--space-md);
    }

    h1.sql-outcome {
      font-size: var(--text-2xl);
      margin: var(--space-md) 0;
    }

    /* The question and the result, inside the panel; the header's tagline
       keeps the page's left edge (system_3 #12885). */
    .quiz-container h2 {
      font-size: var(--text-lg);
      margin-bottom: var(--space-lg);
      text-align: center;
    }

    .progress-bar {
      flex-wrap: wrap;
      gap: var(--space-xs);
      margin: var(--space-lg) 0;
      padding: var(--space-md) var(--space-sm);
    }

    .progress-step {
      width: 35px;
      height: 35px;
      font-size: var(--text-sm);
    }

    .option {
      margin-bottom: var(--space-lg);
      padding: var(--space-md);
      border-radius: var(--radius-md);
      border: 2px solid var(--border-subtle);
      transition: filter var(--transition-moderate), transform var(--transition-moderate);
    }

    .option:hover {
      filter: brightness(0.95);
      border-color: var(--brand-primary);
    }

    label {
      font-size: var(--text-base);
      padding-left: var(--space-xl);
      line-height: 1.4;
    }

    input[type='radio'] {
      margin-right: var(--space-md);
      transform: scale(1.2);
    }

    button {
      margin: var(--space-xl) auto;
    }

    .quiz-next {
      margin: var(--space-xl) 0;
    }

    blockquote {
      margin: var(--space-md) 0;
      padding: var(--space-md) var(--space-lg);
      font-size: var(--text-base);
      border-radius: 0 var(--radius-md) var(--radius-md) 0;
    }

    .chart-container {
      height: 300px;
      margin: var(--space-md) auto;
    }
  }

  /* Touch devices */
  @media (hover: none) and (pointer: coarse) {
    .option:hover {
      filter: none;
      transform: none;
      border-color: var(--border-subtle);
    }

    .option:active {
      filter: brightness(0.95);
      border-color: var(--brand-primary);
    }

    .progress-step:hover {
      transform: none;
    }

    .progress-step:active {
      transform: scale(0.95);
    }

    button:hover:not(:disabled) {
      filter: none;
      transform: none;
    }

    button:active:not(:disabled) {
      filter: brightness(0.9);
      transform: scale(0.98);
    }

    input[type='radio'] {
      min-width: 24px;
      min-height: 24px;
    }
  }
</style>
