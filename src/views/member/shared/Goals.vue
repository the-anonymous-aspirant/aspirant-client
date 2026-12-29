<template>
  <div class="goals-view page">
    <ApplicationHeader title="Goal Trees" back-to="/member" back-label="Member" />
    <h2 class="page-subtitle">Plan and track your goals</h2>

    <div class="goals-card">
      <div class="card-header">
        <h3>Your Trees</h3>
        <AspButton class="lone-primary" variant="primary" @click="showCreateDialog = true" :disabled="creating">
          + New Tree
        </AspButton>
      </div>

      <div v-if="loading" class="loading-text">Loading trees...</div>
      <ReadState
        v-else-if="error"
        state="failed"
        heading="Your goal trees did not load"
        message="We could not reach the server. This is usually temporary."
        @retry="fetchTrees"
      />
      <div v-else-if="trees.length === 0" class="empty-text">
        No goal trees yet. Create one to get started.
      </div>
      <div v-else class="tree-list">
        <div v-for="tree in trees" :key="tree.id" class="tree-item" @click="openTree(tree.id)">
          <div class="tree-info">
            <span class="tree-name">{{ tree.name }}</span>
            <span class="tree-date">{{ formatDate(tree.updated_at) }}</span>
          </div>
          <div class="tree-actions" @click.stop>
            <AspTooltip content="Rename">
              <AspButton variant="ghost" size="icon" aria-label="Rename" @click="startRename(tree)">
                &#9998;
              </AspButton>
            </AspTooltip>
            <AspTooltip content="Delete">
              <AspButton variant="ghost" size="icon" aria-label="Delete" @click="confirmDelete(tree)">
                &#10005;
              </AspButton>
            </AspTooltip>
          </div>
        </div>
      </div>
    </div>

    <!-- Create Dialog — AspModal, not a hand-rolled scrim: the native had no
         role="dialog", no aria-modal, no focus trap and no Escape (#4517). Back
         still closes it — the directive cannot bind to AspModal's teleported
         root, so the history entry follows the state edge via overlayHistoryWatch
         (see the watch block). -->
    <AspModal
      :open="showCreateDialog"
      title="Create New Tree"
      size="sm"
      :show-close="false"
      :initial-focus="createFocusTarget"
      @update:open="(open) => (open ? null : cancelCreate())"
    >
      <!-- ref kept verbatim: `this.$refs.createInput?.focus()` reaches the
           inner <input> through AspInput's defineExpose (#4303). The ref still
           resolves across AspModal's Teleport because it is set in this same
           component's render. -->
      <AspInput
        ref="createInput"
        v-model="newTreeName"
        placeholder="Tree name"
        maxlength="100"
        @keyup.enter="createTree"
      />
      <div v-if="createError" class="error-text">{{ createError }}</div>
      <template #footer>
        <AspButton variant="secondary" @click="cancelCreate">Cancel</AspButton>
        <AspButton variant="primary" @click="createTree" :disabled="creating || !newTreeName.trim()">
          {{ creating ? 'Creating...' : 'Create' }}
        </AspButton>
      </template>
    </AspModal>

    <!-- Rename Dialog -->
    <AspModal
      :open="showRenameDialog"
      title="Rename Tree"
      size="sm"
      :show-close="false"
      :initial-focus="renameFocusTarget"
      @update:open="(open) => (open ? null : cancelRename())"
    >
      <AspInput
        ref="renameInput"
        v-model="renameValue"
        placeholder="New name"
        maxlength="100"
        @keyup.enter="renameTree"
      />
      <div v-if="renameError" class="error-text">{{ renameError }}</div>
      <template #footer>
        <AspButton variant="secondary" @click="cancelRename">Cancel</AspButton>
        <AspButton variant="primary" @click="renameTree" :disabled="renaming || !renameValue.trim()">
          {{ renaming ? 'Renaming...' : 'Rename' }}
        </AspButton>
      </template>
    </AspModal>

    <!-- Delete Confirmation -->
    <AspModal
      :open="showDeleteDialog"
      title="Delete Tree"
      size="sm"
      @update:open="(open) => (open ? null : cancelDelete())"
    >
      <p class="dialog-message">
        Are you sure you want to delete <strong>{{ deleteTarget?.name }}</strong>?
        This will also delete all nodes and comments.
      </p>
      <div v-if="deleteError" class="error-text">{{ deleteError }}</div>
      <template #footer>
        <AspButton variant="secondary" @click="cancelDelete">Cancel</AspButton>
        <AspButton variant="destructive" @click="deleteTree" :disabled="deleting">
          {{ deleting ? 'Deleting...' : 'Delete' }}
        </AspButton>
      </template>
    </AspModal>
  </div>
</template>

<script>
import axios from 'axios';
import ReadState from '../../../components/ReadState.vue';
import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
import { AspButton, AspInput, AspModal, AspTooltip } from '@aspirant/design-system';
import { overlayHistoryWatch } from '../../../directives/overlayHistory.js';

export default {
  components: { ApplicationHeader, AspButton, AspInput, AspModal, AspTooltip, ReadState },
  data() {
    return {
      trees: [],
      loading: true,
      error: false,

      showCreateDialog: false,
      newTreeName: '',
      creating: false,
      createError: null,

      showRenameDialog: false,
      renameTarget: null,
      renameValue: '',
      renaming: false,
      renameError: null,

      showDeleteDialog: false,
      deleteTarget: null,
      deleting: false,
      deleteError: null,
    };
  },
  methods: {
    async fetchTrees() {
      this.loading = true;
      this.error = null;
      try {
        const resp = await axios.get('/api/goals/trees');
        this.trees = resp.data;
      } catch (err) {
        // The console keeps the detail; the page says what happened (#5303).
        // The old line put "Failed to load trees: Request failed with status
        // code 401" on screen as the page body.
        console.error('Goals: could not load trees', err);
        this.error = true;
      }
      this.loading = false;
    },

    openTree(treeId) {
      this.$router.push({ path: `/member/shared/goals/${treeId}` });
    },

    async createTree() {
      if (!this.newTreeName.trim()) return;
      this.creating = true;
      this.createError = null;
      try {
        await axios.post('/api/goals/trees', { name: this.newTreeName.trim() });
        this.showCreateDialog = false;
        this.newTreeName = '';
        await this.fetchTrees();
      } catch (err) {
        // The API's own message is product prose and stays; `err.message`
        // was axios's, and that is the part that leaked (#5303).
        this.createError =
          err.response?.data?.error?.message || 'The tree could not be created. Try again.';
      }
      this.creating = false;
    },

    cancelCreate() {
      this.showCreateDialog = false;
      this.newTreeName = '';
      this.createError = null;
    },

    startRename(tree) {
      this.renameTarget = tree;
      this.renameValue = tree.name;
      this.renameError = null;
      this.showRenameDialog = true;
    },
    // Where each dialog puts focus when it opens. AspModal moves focus once
    // its content has rendered (system_3 #12335), after any nextTick focus()
    // here, so the field is named to it instead (#13182). Rename selects the
    // existing name, which the focus keeps.
    createFocusTarget() {
      return this.$refs.createInput?.el;
    },
    renameFocusTarget() {
      const el = this.$refs.renameInput?.el;
      el?.select();
      return el;
    },

    async renameTree() {
      if (!this.renameValue.trim() || !this.renameTarget) return;
      this.renaming = true;
      this.renameError = null;
      try {
        await axios.patch(`/api/goals/trees/${this.renameTarget.id}`, {
          name: this.renameValue.trim(),
        });
        this.showRenameDialog = false;
        this.renameTarget = null;
        this.renameValue = '';
        await this.fetchTrees();
      } catch (err) {
        // The API's own message is product prose and stays; `err.message`
        // was axios's, and that is the part that leaked (#5303).
        this.renameError =
          err.response?.data?.error?.message || 'The tree could not be renamed. Try again.';
      }
      this.renaming = false;
    },

    cancelRename() {
      this.showRenameDialog = false;
      this.renameTarget = null;
      this.renameValue = '';
      this.renameError = null;
    },

    confirmDelete(tree) {
      this.deleteTarget = tree;
      this.deleteError = null;
      this.showDeleteDialog = true;
    },

    async deleteTree() {
      if (!this.deleteTarget) return;
      this.deleting = true;
      this.deleteError = null;
      try {
        await axios.delete(`/api/goals/trees/${this.deleteTarget.id}`);
        this.showDeleteDialog = false;
        this.deleteTarget = null;
        await this.fetchTrees();
      } catch (err) {
        // The API's own message is product prose and stays; `err.message`
        // was axios's, and that is the part that leaked (#5303).
        this.deleteError =
          err.response?.data?.error?.message || 'The tree could not be deleted. Try again.';
      }
      this.deleting = false;
    },

    cancelDelete() {
      this.showDeleteDialog = false;
      this.deleteTarget = null;
      this.deleteError = null;
    },

    formatDate(dateStr) {
      if (!dateStr) return '';
      const d = new Date(dateStr);
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    },
  },
  watch: {
    // Back closes each dialog rather than leaving the page (#4172); the
    // directive cannot bind to AspModal's teleported root, so the history entry
    // follows the state edge — see overlayHistory.js. Focus on open is the
    // modal's, through `initial-focus` (#13182).
    showCreateDialog: overlayHistoryWatch('cancelCreate'),
    showRenameDialog: overlayHistoryWatch('cancelRename'),
    showDeleteDialog: overlayHistoryWatch('cancelDelete'),
  },
  mounted() {
    this.fetchTrees();
  },
};
</script>

<style scoped>
/* The gutter is the shell's (.page, #9501, §3.121): no padding, no 100vh, no
   centring. The 900px cap is the reading width, held at the gutter (§3.114). */
.goals-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 900px;
  margin: 0;
  color: var(--text-on-light);
}

.page-subtitle {
  color: var(--text-muted);
  font-weight: normal;
  margin-bottom: var(--space-xl);
}

.loading-text,
.empty-text {
  color: var(--text-muted);
  font-size: var(--text-lg);
  padding: var(--space-xl) 0;
  text-align: center;
}

.error-text {
  color: var(--feedback-error);
  font-size: var(--text-sm);
  margin-top: var(--space-sm);
}

.goals-card {
  background-color: var(--surface-card);
  /* #3027/§3.18: a component that paints a surface must pair it with its own
     ink. This card painted --surface-card and inherited the page's ink, so
     currentColor inside it was the same value as the surface — .tree-date
     (which derives from currentColor) rendered at 1.00:1, invisible, and so
     did the two row-action glyphs. The port surfaced it: AspButton's ghost ink
     is a currentColor mix by design, so it inherits whatever the consumer's
     surface declares — and this one declared nothing. */
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-lg);
}

.card-header h3 {
  color: var(--text-heading-card);
  font-size: var(--text-lg);
  margin: 0;
}


.tree-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.tree-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-md);
  background-color: var(--surface-card-inner);
  border-radius: var(--radius-lg);
  cursor: pointer;
  transition: background-color var(--transition-moderate), transform var(--transition-moderate);
}

.tree-item:hover {
  filter: brightness(1.1);
  transform: translateX(4px);
}

.tree-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
}

.tree-name {
  color: var(--text-on-dark);
  font-size: var(--text-base);
  font-weight: 500;
}

.tree-date {
  color: var(--text-muted);
  font-size: var(--text-xs);
}

.tree-actions {
  display: flex;
  gap: var(--space-xs);
}

/* The two row actions are AspButton variant="ghost" size="icon" — the DS owns
   their paint, hover, focus ring and the 44px square target (§3.23 rule-4), so
   .btn-action / .btn-delete are deleted rather than reduced: a scoped rule
   lands on the DS root and overrides the component the port just adopted
   (#4323/#4324 measured that live). The red delete-hover goes with them; the
   AspTooltip content and the aria-label carry the meaning. */

/* Dialog Overlay */
/* Scrim, panel and footer-row rules deleted with the AspModal port (#4517):
   AspModal owns the fixed scrim, the dark card panel + radius, the title, and
   the flex-end footer that .dialog-overlay / .dialog / .dialog h3 /
   .dialog-actions used to hand-draw. */

/* §3.86: an always-live data-entry control on a dark card adopts the DS control
   fill. Both fields are AspInput now, so the rule that painted this dialog's
   well by hand is gone rather than retuned — there is no native <input> left in
   the dialog for it to reach.

   What actually changes, measured on the built page rather than assumed: the
   old box was a 1px --border-card (#ffb300, amber) around a translucent
   --surface-card-inner well; the new one is the DS control, --surface-elevated
   behind --text-body. Both clear the WCAG 1.4.11 3:1 non-text floor, and they
   clear it by DIFFERENT mechanisms in each theme — in light the near-white fill
   carries the boundary against the #424242 card at 9.55:1 while the border
   alone is 2.21:1; in dark the fill goes to 1.14:1 and the #cccccc border
   carries it at 8.94:1. So this is a design-of-record adoption, not a contrast
   fix: the old boundary was legible too. Value ink measures 9.55:1 light /
   9.57:1 dark either way. */

.dialog-message {
  color: var(--text-on-dark);
  font-size: var(--text-sm);
  margin: 0 0 var(--space-md) 0;
  line-height: 1.5;
}



@media (max-width: 768px) {
  .card-header {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-sm);
  }

  .tree-item {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-sm);
  }

  .tree-actions {
    align-self: flex-end;
  }
}
/* Below 640px "+ New Tree" is a labelled button alone in its slot,
   so it takes the 44px touch target; unchanged from 640px up (§3.99 as
   amended by system_3 #14491; UX walk AM:1, system_3 #15185). Natural width. */
@media (max-width: 639.98px) {
  .lone-primary {
    min-height: 44px;
  }
}
</style>
