<template>
  <!-- A lazily loaded route whose file still failed after one automatic reload
       (system_3 #13575, design c85700). Try again reloads the whole page: a
       reload is the one thing that can fetch the current release's file. No
       stillWorks line: the other lazy routes can fail the same way. -->
  <div class="route-load-failed page" data-test="route-load-failed">
    <ReadState
      state="failed"
      heading="This page did not load"
      message="The site reloaded once and still could not fetch it. Check your connection, or wait a minute, then try again."
      @retry="reload"
    />
  </div>
</template>

<script setup lang="js">
  import ReadState from '../components/ReadState.vue';

  function reload() {
    window.location.reload();
  }
</script>
