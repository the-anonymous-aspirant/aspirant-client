<template>
  <div class="not-found page">
    <div class="not-found-content">
      <h1 class="not-found-title">Page not found</h1>
      <p class="not-found-message">
        There is nothing at <code>{{ attemptedPath }}</code>.
      </p>
      <AspButton variant="primary" to="/" class="not-found-home">
        Back to the home page
      </AspButton>
    </div>
  </div>
</template>

<script setup lang="js">
  import { computed } from 'vue';
  import { useRoute } from 'vue-router';
  import { AspButton } from '@aspirant/design-system';

  const route = useRoute();
  const attemptedPath = computed(() => route.fullPath);
</script>

<style scoped>
  /* At the shell's gutter, left-aligned (#9192, §3.114). The 60vh box that
     centred the message vertically is gone, so its title starts at the one
     title y; 480px is the content block's reading cap. */
  .not-found-content {
    max-width: 480px;
  }

  /* The route title on the one title step (#9193, §3.120): no size of its own. */
  .not-found-title {
    margin: 0 0 var(--space-sm) 0;
    color: var(--text-on-light);
  }

  .not-found-message {
    margin: 0 0 var(--space-lg) 0;
    color: var(--text-on-light);
    word-break: break-word;
  }

  /* Below 640px this is a labelled button alone in its slot, so it takes the
     44px touch target, at its natural width; unchanged from 640px up (§3.99
     as amended by system_3 #14491; UX walk AP:1, system_3 #15178). */
  @media (max-width: 639.98px) {
    .not-found-home {
      min-height: 44px;
    }
  }

  .not-found-message code {
    font-family: var(--font-family-mono);
    word-break: break-all;
  }
</style>
