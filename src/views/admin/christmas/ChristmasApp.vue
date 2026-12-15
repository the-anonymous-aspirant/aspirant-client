<template>
  <div class="christmas-app page" data-test="christmas-app">
    <header class="christmas-head">
      <ApplicationHeader title="Christmas cards" back-to="/member" back-label="Member" />
      <!-- #13666 (design ack c86584 3): the admin's Play and Control both
           read and move flowah's one hunt, so the admin is told so, on both
           tabs. Plain text, no live region. -->
      <p v-if="isAdmin" class="hunt-line" data-test="christmas-hunt-line">This is flowah's hunt. A card you solve in Play is solved for zir too.</p>
    </header>

    <!-- A Member who is not the player: the refusal, in words that promise
         nothing (as Invoices words it). Not access control: the server's
         gate answers 403 to every /christmas call of theirs. -->
    <ReadState
      v-if="!mayPlay"
      state="refused"
      heading="The Christmas cards are not available to your account"
      :message="null"
      data-test="christmas-forbidden"
    />

    <!-- The admin: Play and Control as tabs. -->
    <template v-else-if="isAdmin">
      <div class="tabs-row">
        <AspSegmented
          :options="tabOptions"
          :model-value="activeTab"
          as="tabs"
          aria-label="Christmas cards sections"
          @update:model-value="selectTab"
        />
      </div>

      <section v-if="activeTab === 'play'" id="christmas-panel-play" role="tabpanel" data-test="christmas-panel-play">
        <ChristmasPlay can-control />
      </section>
      <section v-else id="christmas-panel-control" role="tabpanel" data-test="christmas-panel-control">
        <ChristmasControl />
      </section>
    </template>

    <!-- The player: Play alone. One tab is not a choice, so there is no tab
         row, and with no tab list Play is not a tab panel (design ack c86584
         2). -->
    <section v-else data-test="christmas-panel-play">
      <ChristmasPlay />
    </section>
  </div>
</template>

<script>
import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
// system_3 #12582: the Christmas cards, a picture puzzle for one player.
// Since #13666 the page is the player's Personal app
// (/member/personal/christmas): the player sees Play alone, and an admin sees
// Play and Control. The server is the gate: Play's routes let the player and
// an Admin through, Control's only an Admin. This shell only picks what to
// show, from the identity stored at login. Play is the puzzle; Control holds
// the words, the pictures, the closing sentence, the opening times and "go
// back to card".
import { AspSegmented } from '@aspirant/design-system';
import ReadState from '@/components/ReadState.vue';
import { ownsPersonalApp } from '@/views/member/apps.js';
import ChristmasControl from './ChristmasControl.vue';
import ChristmasPlay from './ChristmasPlay.vue';

const CHRISTMAS_PATH = '/member/personal/christmas';

const TABS = [
  { value: 'play', label: 'Play', controls: 'christmas-panel-play', attrs: { 'data-test': 'christmas-tab-play' } },
  { value: 'control', label: 'Control', controls: 'christmas-panel-control', attrs: { 'data-test': 'christmas-tab-control' } },
];

const isAdminRole = () => (localStorage.getItem('user_role') || '').toLowerCase() === 'admin';

export default {
  name: 'ChristmasApp',
  components: { ApplicationHeader, AspSegmented, ChristmasControl, ChristmasPlay, ReadState },
  data() {
    return {
      tabOptions: TABS,
      isAdmin: isAdminRole(),
      mayPlay: ownsPersonalApp('christmas', localStorage.getItem('user_name'), localStorage.getItem('user_role')),
    };
  },
  computed: {
    activeTab() {
      return this.isAdmin && this.$route.params.tab === 'control' ? 'control' : 'play';
    },
  },
  created() {
    // Control is the admin's: anyone else at /control is put on Play, in
    // place, so Back does not return to it.
    if (!this.isAdmin && this.$route.params.tab === 'control') this.$router.replace(CHRISTMAS_PATH);
  },
  methods: {
    selectTab(value) {
      if (value === this.activeTab) return;
      this.$router.push(value === 'control' ? `${CHRISTMAS_PATH}/control` : CHRISTMAS_PATH);
    },
  },
};
</script>

<style scoped>
.christmas-app {
  max-width: 960px;
  margin: 0;
}
.christmas-head h1 {
  margin: 0 0 var(--space-2, 8px);
}
.hunt-line {
  margin: 0 0 var(--space-4, 16px);
  color: var(--text-muted);
}
.tabs-row {
  display: flex;
  justify-content: flex-start;
  margin-bottom: var(--space-4, 16px);
  overflow-x: auto;
}
</style>
