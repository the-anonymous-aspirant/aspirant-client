<template>
  <div class="quiz-hub page">
    <ApplicationHeader title="Quiz Center" back-to="/applications" back-label="Applications" />
    <h2 class="page-subtitle">Test your knowledge and discover your personality!</h2>
    <div class="quiz-list">
      <application-card
        v-for="quiz in quizzes"
        :key="quiz.route"
        :image-url="quizImages[quiz.route] || ''"
        :title="quiz.title"
        :description="quiz.description"
        :route="quiz.route"
        @card-click="goToQuiz"
      />
    </div>
  </div>
</template>

<script>
  import AssetManager from '../../asset_manager';
  import ApplicationCard from '../../components/ApplicationCard.vue';
  import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';

  // The Quiz Center roster (#4842) — the ONE definition of this hub's tiles,
  // lifted from the former inline <application-card> list so the grid renders
  // with v-for, the way views/applications/Applications.vue and
  // views/MemberView.vue already do. Titles, descriptions, routes and icon
  // keys are unchanged from the markup this replaces.
  //
  // `route` is the path suffix under `/quizzes/`; `icon` is an asset-manager
  // key. Adding a quiz used to mean three edits in this file (a card block, a
  // `quizImages` key, a `loadImages()` line) plus one in the router — it is
  // now one row here plus the router entry.
  //
  // The route strings are still typed twice: here, and in the `// Quiz routes`
  // block of src/router/router.js, which also needs the per-route component
  // import. Unifying the two was left out of scope by #4842; if a route moves,
  // both places move together.
  const QUIZZES = [
    {
      title: 'RGB Guesser',
      description: 'Test your colour perception skills',
      route: 'rbguesser',
      icon: 'rbguesser_icon',
    },
    {
      title: 'Personality Test: SQL',
      description: 'Find out which SQL predicate you are',
      route: 'sql',
      icon: 'sql_icon',
    },
    {
      title: 'Innovation Quiz',
      description: 'Learn about key innovations in history',
      route: 'timeline-tech',
      icon: 'timeline_tech_icon',
    },
    {
      title: 'People Quiz',
      description: 'Learn about key historical figures',
      route: 'timeline-people',
      icon: 'timeline_people_icon',
    },
    {
      title: 'Conflict Quiz',
      description: 'Learn about key conflicts in history',
      route: 'timeline-conflicts',
      icon: 'timeline_conflicts_icon',
    },
  ];

  export default {
    name: 'QuizHub',
    components: {
      ApplicationHeader,
      ApplicationCard,
    },
    data() {
      return {
        quizzes: QUIZZES,
        // Keyed by route so the template looks an icon up by the same field
        // the card is keyed on; empty until loadImages() resolves.
        quizImages: {},
      };
    },
    methods: {
      goToQuiz(quiz) {
        this.$router.push({ path: `/quizzes/${quiz.toLowerCase()}` });
      },
      async loadImages() {
        await Promise.all(
          QUIZZES.map(async (quiz) => {
            try {
              this.quizImages[quiz.route] = await AssetManager.getAsset(quiz.icon);
            } catch (error) {
              console.error(`Failed to load ${quiz.icon}:`, error);
            }
          })
        );
      },
    },
    mounted() {
      this.loadImages();
    },
  };
</script>

<style scoped>
  /* The shell's .app-main carries the one gutter and .page the one title y
     (system_3 #9192, #9286): no root padding, no 100vh box (it scrolled 64 px
     past the content), nothing centred at page level (§3.114). */

  .quiz-hub h2 {
    margin-bottom: var(--space-xl);
  }

  /* No inner padding: the first tile starts on the page gutter, with the
     heading (§3.114; system_3 #15198, UX walk 12-29 AG:1). */
  .quiz-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: var(--space-lg);
    margin: var(--space-lg) 0 0;
    width: 100%;
    max-width: 900px;
  }

  @media (max-width: 767px) {
    .quiz-list {
      grid-template-columns: repeat(2, 1fr);
      gap: var(--space-md);
    }

  }

  /* #5327: the per-hub `.quiz-list :deep(...)` restatement of ApplicationCard's own
     defaults was deleted here. Every declaration in it (card height, image
     height/padding, card-content padding/gap, h2 font-size/margin, p
     font-size) was byte-identical to the component's own scoped style, in all
     five hubs — so it was restatement, not customisation, and five copies of
     one number is what #5323's acceptance names as the thing not to do. The
     component governs; a hub that genuinely needs to differ should say so and
     say why. */
</style>
