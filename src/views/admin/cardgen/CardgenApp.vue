<template>
  <div class="cardgen-app page" data-test="cardgen-app">
    <header class="cardgen-head">
      <ApplicationHeader title="Card Editor" back-to="/admin" back-label="Admin" />
      <!-- The admin pages' one subtitle (system_3 #14329, from #11010 AA8): an
           h2.page-subtitle, as on Users or Assets, not a smaller paragraph. -->
      <h2 class="page-subtitle">
        Templated cards for the Constellations game: assets, templates with inheritance,
        cards with version history, and print export.
      </h2>
    </header>

    <div class="tabs-row">
      <AspSegmented
        :options="tabOptions"
        :model-value="activeTab"
        as="tabs"
        aria-label="Card editor sections"
        @update:model-value="selectTab"
      />
    </div>

    <section v-if="activeTab === 'assets'" id="cardgen-panel-assets" role="tabpanel" data-test="cardgen-panel-assets">
      <AssetsPanel />
    </section>
    <section v-else-if="activeTab === 'templates'" id="cardgen-panel-templates" role="tabpanel" data-test="cardgen-panel-templates">
      <TemplatesPanel :item-id="itemId" />
    </section>
    <section v-else-if="activeTab === 'cards'" id="cardgen-panel-cards" role="tabpanel" data-test="cardgen-panel-cards">
      <CardsPanel :item-id="itemId" />
    </section>
    <section v-else id="cardgen-panel-export" role="tabpanel" data-test="cardgen-panel-export">
      <ExportPanel />
    </section>
  </div>
</template>

<script>
import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
// system_3 #8634 / #8645: the admin-only card editor's shell. Operator decision
// 1 makes the whole app admin-only: the route carries meta ADMIN and the
// server gates every /cardgen/* route to Admin; what this view renders is
// visibility, not access. The four tabs are the app's sections; each panel is
// filled by its own subtask (B3 assets, C1 templates, C2 cards and B4 review,
// C3 export). The active tab is the optional :tab route param, so a section
// has a URL.
import { AspSegmented } from '@aspirant/design-system';
import AssetsPanel from './AssetsPanel.vue';
import CardsPanel from './CardsPanel.vue';
import ExportPanel from './ExportPanel.vue';
import TemplatesPanel from './TemplatesPanel.vue';

export const CARDGEN_TABS = [
  { value: 'assets', label: 'Assets', controls: 'cardgen-panel-assets', attrs: { 'data-test': 'cardgen-tab-assets' } },
  { value: 'templates', label: 'Templates', controls: 'cardgen-panel-templates', attrs: { 'data-test': 'cardgen-tab-templates' } },
  { value: 'cards', label: 'Cards', controls: 'cardgen-panel-cards', attrs: { 'data-test': 'cardgen-tab-cards' } },
  { value: 'export', label: 'Export', controls: 'cardgen-panel-export', attrs: { 'data-test': 'cardgen-tab-export' } },
];

const TAB_VALUES = new Set(CARDGEN_TABS.map((t) => t.value));

export default {
  name: 'CardgenApp',
  components: { ApplicationHeader, AspSegmented, AssetsPanel, CardsPanel, TemplatesPanel, ExportPanel },
  data() {
    return { tabOptions: CARDGEN_TABS };
  },
  computed: {
    activeTab() {
      const tab = this.$route.params.tab;
      return TAB_VALUES.has(tab) ? tab : 'assets';
    },
    /** The addressed template or card (#8753 req 10): a positive integer or null. */
    itemId() {
      const raw = this.$route.params.id;
      const n = Number(raw);
      return raw != null && raw !== '' && Number.isInteger(n) && n > 0 ? n : null;
    },
  },
  methods: {
    selectTab(value) {
      if (!TAB_VALUES.has(value) || value === this.activeTab) return;
      this.$router.push(`/admin/cardgen/${value}`);
    },
  },
};
</script>

<style scoped>
.cardgen-app {
  /* One gutter (#8753 req 6, §3.114; system_3 #9501): the shell's .app-main
     carries it and .page the title y, so the editor adds no padding of its own
     and its 1200px cap starts at the gutter rather than centring. The title
     sits in .cardgen-head, the root's first child, which .page also covers. */
  max-width: 1200px;
  margin: 0;
}
.tabs-row {
  margin: var(--space-4, 16px) 0;
}
.tabs-row {
  display: flex;
  justify-content: flex-start;
  margin-bottom: var(--space-4, 16px);
  overflow-x: auto;
}
</style>
