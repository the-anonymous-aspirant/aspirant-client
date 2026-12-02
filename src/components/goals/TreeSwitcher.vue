<template>
  <div class="tree-switcher" ref="switcherRef">
    <!-- Ported from a hand-painted native <button> (#4513). The native set
         --surface-card-inner / --border-card / --text-on-dark by hand, which is
         a consumer-side re-draw of variant="secondary" — so the port hands the
         paint back to the DS and keeps only the 240px cap, which is layout the
         DS cannot know. The disclosure arrow rides #iconRight (the DS slot for
         exactly this), so `.btn__label` still owns the name and the arrow stays
         out of the accessible name. The port also ADDS aria-haspopup and
         aria-expanded: the native announced nothing about the menu it opens. -->
    <AspButton
      variant="secondary"
      class="switcher-trigger"
      aria-haspopup="menu"
      :aria-expanded="isOpen"
      @click="toggleDropdown"
    >
      {{ activeTreeName || 'Select tree' }}
      <template #iconRight>
        <!-- aria-hidden because #iconRight is INSIDE the button, so the glyph
             would otherwise join the accessible name ("Existing name ▾"). The
             open/closed state it draws is already announced, properly, by the
             aria-expanded above. -->
        <span class="trigger-arrow" :class="{ open: isOpen }" aria-hidden="true">&#9662;</span>
      </template>
    </AspButton>

    <div v-if="isOpen" class="switcher-dropdown">
      <div class="dropdown-list">
        <div
          v-for="tree in trees"
          :key="tree.id"
          class="dropdown-item"
          :class="{ active: tree.id === activeTreeId }"
          @click="switchTree(tree)"
        >
          <span class="item-name">{{ tree.name }}</span>
          <div class="item-actions" @click.stop>
            <AspTooltip content="Rename">
              <AspButton variant="ghost" size="icon" aria-label="Rename" @click="startRename(tree)">&#9998;</AspButton>
            </AspTooltip>
            <AspTooltip content="Delete">
              <AspButton variant="ghost" size="icon" aria-label="Delete" @click="startDelete(tree)">&#10005;</AspButton>
            </AspTooltip>
          </div>
        </div>
        <div v-if="trees.length === 0 && !loadingTrees" class="dropdown-empty">
          No trees yet
        </div>
        <div v-if="loadingTrees" class="dropdown-empty">Loading...</div>
      </div>
      <!-- HELD native, and the reason is the box, not the label (#4513). This
           is the footer row of .dropdown-list: full-bleed, left-aligned, and
           separated by a border-top from the rows above it — a menu affordance,
           the same shape as ValuationStatement's .row-menu-item set. AspButton
           is a centred inline-flex pill with its own radius and padding; every
           one of its four variants draws that box (the variant validator is a
           closed set, AspButton.vue:8), so the port would put a pill inside a
           list of rows.
           The near-miss is NOT AspButton but AspList variant="interactive" +
           AspListItem, whose .list-item__inner already IS a full-width,
           text-align:start, background:none, font:inherit <button> — the right
           box. What it cannot do is carry the semantics: its <ul>, <li> and
           inner <button> are hard-coded elements with no role override, and
           AspListItem sets neither inheritAttrs:false nor v-bind="$attrs"
           (unlike AspInput/AspTextarea/AspTooltip), so a consumer-supplied
           role="menuitem" lands on the <li> — the wrong element — silently.
           Filed as DS gap #4515; that, not this call site, is what has to close
           first. (DS read at origin/main b44561a, 2026-08-28T20:52Z.) -->
      <button class="btn-new-tree" @click="startCreate">+ New Tree</button>
    </div>

    <!-- Rename dialog — AspModal, not a hand-rolled scrim (#4517). This is a
         setup() component, so Back-close binds via useOverlayHistory on the
         open ref rather than the Options overlayHistoryWatch or the directive
         (which cannot reach AspModal's teleported root, #4446). -->
    <AspModal
      :open="showRename"
      title="Rename Tree"
      size="sm"
      :show-close="false"
      :initial-focus="renameFocusTarget"
      @update:open="(open) => (open ? null : cancelRename())"
    >
      <!-- The ref stays exactly as it was, and that is the point: with
           AspInput's defineExpose (#4303) `renameInput.value.focus()` and
           `.select()` reach the inner <input> unchanged. The ref still resolves
           across AspModal's Teleport because it is set in this component's
           render. -->
      <AspInput
        ref="renameInput"
        v-model="renameValue"
        placeholder="New name"
        maxlength="100"
        @keyup.enter="submitRename"
      />
      <div v-if="renameError" class="error-text">{{ renameError }}</div>
      <template #footer>
        <AspButton variant="secondary" @click="cancelRename">Cancel</AspButton>
        <AspButton
          variant="primary"
          @click="submitRename"
          :disabled="renaming || !renameValue.trim()"
        >
          {{ renaming ? 'Saving...' : 'Rename' }}
        </AspButton>
      </template>
    </AspModal>

    <!-- Create dialog -->
    <AspModal
      :open="showCreate"
      title="New Tree"
      size="sm"
      :show-close="false"
      :initial-focus="createFocusTarget"
      @update:open="(open) => (open ? null : cancelCreate())"
    >
      <AspInput
        ref="createInput"
        v-model="createValue"
        placeholder="Tree name"
        maxlength="100"
        @keyup.enter="submitCreate"
      />
      <div v-if="createError" class="error-text">{{ createError }}</div>
      <template #footer>
        <AspButton variant="secondary" @click="cancelCreate">Cancel</AspButton>
        <AspButton
          variant="primary"
          @click="submitCreate"
          :disabled="creating || !createValue.trim()"
        >
          {{ creating ? 'Creating...' : 'Create' }}
        </AspButton>
      </template>
    </AspModal>

    <!-- Delete confirmation -->
    <AspModal
      :open="showDelete"
      title="Delete Tree"
      size="sm"
      @update:open="(open) => (open ? null : cancelDelete())"
    >
      <p class="dialog-message">
        Delete <strong>{{ deleteTarget?.name }}</strong>? All nodes and comments will be removed.
      </p>
      <div v-if="deleteError" class="error-text">{{ deleteError }}</div>
      <template #footer>
        <AspButton variant="secondary" @click="cancelDelete">Cancel</AspButton>
        <AspButton variant="destructive" @click="submitDelete" :disabled="deleting">
          {{ deleting ? 'Deleting...' : 'Delete' }}
        </AspButton>
      </template>
    </AspModal>
  </div>
</template>

<script>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRouter } from 'vue-router';

import axios from 'axios';
import { AspButton, AspInput, AspModal, AspTooltip } from '@aspirant/design-system';
import { useOverlayHistory } from '../../directives/overlayHistory.js';

export default {
  components: { AspButton, AspInput, AspModal, AspTooltip },
  props: {
    activeTreeId: { type: String, default: null },
  },
  emits: ['tree-switched', 'tree-renamed', 'tree-created', 'tree-deleted'],
  setup(props, { emit }) {
    const router = useRouter();
    const switcherRef = ref(null);

    const isOpen = ref(false);
    const trees = ref([]);
    const loadingTrees = ref(false);
    const activeTreeName = ref('');

    const showRename = ref(false);
    const renameTarget = ref(null);
    const renameValue = ref('');
    const renaming = ref(false);
    const renameError = ref(null);
    const renameInput = ref(null);

    const showCreate = ref(false);
    const createValue = ref('');
    const creating = ref(false);
    const createError = ref(null);
    const createInput = ref(null);

    const showDelete = ref(false);
    const deleteTarget = ref(null);
    const deleting = ref(false);
    const deleteError = ref(null);

    async function fetchTrees() {
      loadingTrees.value = true;
      try {
        const resp = await axios.get('/api/goals/trees');
        trees.value = resp.data || [];
        updateActiveTreeName();
      } catch (err) {
        trees.value = [];
      }
      loadingTrees.value = false;
    }

    // `activeTreeId` arrives as `route.params.id`, which vue-router always
    // hands over as a STRING; `t.id` arrives from /api/goals/trees, where the
    // Go model declares `ID uint json:"id"` and therefore serialises a NUMBER.
    // The two never matched under ===, so this always resolved to undefined and
    // the trigger always read the "Select tree" placeholder — for every tree,
    // in production. Found by #4513 while porting that trigger to AspButton:
    // the accessible-name assertion could not be written truthfully until the
    // name existed. Compared as strings at both call sites; the prop stays
    // typed String, which is what the route actually provides.
    const sameTree = (a, b) => String(a) === String(b);

    function updateActiveTreeName() {
      const active = trees.value.find((t) => sameTree(t.id, props.activeTreeId));
      activeTreeName.value = active?.name || '';
    }

    function toggleDropdown() {
      isOpen.value = !isOpen.value;
      if (isOpen.value) fetchTrees();
    }

    function handleClickOutside(e) {
      if (switcherRef.value && !switcherRef.value.contains(e.target)) {
        isOpen.value = false;
      }
    }

    function switchTree(tree) {
      if (sameTree(tree.id, props.activeTreeId)) {
        isOpen.value = false;
        return;
      }
      isOpen.value = false;
      router.push(`/member/shared/goals/${tree.id}`);
      emit('tree-switched', tree.id);
    }

    // Rename
    function startRename(tree) {
      renameTarget.value = tree;
      renameValue.value = tree.name;
      renameError.value = null;
      showRename.value = true;
      isOpen.value = false;
    }

    // Where each dialog puts focus when it opens. AspModal moves focus once
    // its content has rendered (system_3 #12335), after any nextTick focus()
    // here, so the field is named to it instead (#13182). Rename selects the
    // existing name, which the focus keeps.
    function renameFocusTarget() {
      const el = renameInput.value?.el;
      el?.select();
      return el;
    }

    function createFocusTarget() {
      return createInput.value?.el;
    }

    async function submitRename() {
      if (!renameValue.value.trim() || !renameTarget.value) return;
      renaming.value = true;
      renameError.value = null;
      try {
        await axios.patch(`/api/goals/trees/${renameTarget.value.id}`, {
          name: renameValue.value.trim(),
        });
        showRename.value = false;
        await fetchTrees();
        emit('tree-renamed', renameTarget.value.id, renameValue.value.trim());
        renameTarget.value = null;
        renameValue.value = '';
      } catch (err) {
        renameError.value = err.response?.data?.error?.message || 'The tree could not be renamed. Try again.';
      }
      renaming.value = false;
    }

    function cancelRename() {
      showRename.value = false;
      renameTarget.value = null;
      renameValue.value = '';
      renameError.value = null;
    }

    // Create
    function startCreate() {
      createValue.value = '';
      createError.value = null;
      showCreate.value = true;
      isOpen.value = false;
    }

    async function submitCreate() {
      if (!createValue.value.trim()) return;
      creating.value = true;
      createError.value = null;
      try {
        const resp = await axios.post('/api/goals/trees', { name: createValue.value.trim() });
        showCreate.value = false;
        createValue.value = '';
        await fetchTrees();
        const newTree = resp.data;
        router.push(`/member/shared/goals/${newTree.id}`);
        emit('tree-created', newTree.id);
      } catch (err) {
        createError.value = err.response?.data?.error?.message || 'The tree could not be created. Try again.';
      }
      creating.value = false;
    }

    function cancelCreate() {
      showCreate.value = false;
      createValue.value = '';
      createError.value = null;
    }

    // Delete
    function startDelete(tree) {
      deleteTarget.value = tree;
      deleteError.value = null;
      showDelete.value = true;
      isOpen.value = false;
    }

    async function submitDelete() {
      if (!deleteTarget.value) return;
      deleting.value = true;
      deleteError.value = null;
      try {
        await axios.delete(`/api/goals/trees/${deleteTarget.value.id}`);
        const deletedId = deleteTarget.value.id;
        showDelete.value = false;
        deleteTarget.value = null;
        await fetchTrees();
        emit('tree-deleted', deletedId);
        if (deletedId === props.activeTreeId) {
          if (trees.value.length > 0) {
            router.push(`/member/shared/goals/${trees.value[0].id}`);
          } else {
            router.push('/member/shared/goals');
          }
        }
      } catch (err) {
        deleteError.value = err.response?.data?.error?.message || 'The tree could not be deleted. Try again.';
      }
      deleting.value = false;
    }

    function cancelDelete() {
      showDelete.value = false;
      deleteTarget.value = null;
      deleteError.value = null;
    }

    watch(() => props.activeTreeId, updateActiveTreeName);

    onMounted(() => {
      document.addEventListener('click', handleClickOutside);
      fetchTrees();
    });

    onBeforeUnmount(() => {
      document.removeEventListener('click', handleClickOutside);
    });

    // Back closes the top-most open dialog rather than leaving the page (#4172);
    // each binds its open ref to the same cancel path AspModal's scrim/Escape/✕
    // already use, so a Back-close and a manual close reach one state (#4517).
    useOverlayHistory(showRename, cancelRename);
    useOverlayHistory(showCreate, cancelCreate);
    useOverlayHistory(showDelete, cancelDelete);

    return {
      renameFocusTarget,
      createFocusTarget,
      switcherRef,
      isOpen,
      trees,
      loadingTrees,
      activeTreeName,
      toggleDropdown,
      switchTree,

      showRename,
      renameTarget,
      renameValue,
      renaming,
      renameError,
      renameInput,
      startRename,
      submitRename,
      cancelRename,

      showCreate,
      createValue,
      creating,
      createError,
      createInput,
      startCreate,
      submitCreate,
      cancelCreate,

      showDelete,
      deleteTarget,
      deleting,
      deleteError,
      startDelete,
      submitDelete,
      cancelDelete,
    };
  },
};
</script>

<style scoped>
.tree-switcher {
  position: relative;
}

/* Layout only — the paint left with the native (#4513). AspButton
   variant="secondary" brings an opaque --surface-elevated fill and --text-body
   ink, so it resolves in both themes on its own and needs nothing from here;
   what it cannot know is that a tree name is user-entered and unbounded, hence
   the cap. .btn is inline-flex and .btn__label carries no DS rule at all, so
   the ellipsis has to be set on that span: a flex item will not shrink below
   its content without min-width: 0, and without the shrink there is nothing
   for text-overflow to clip. `.trigger-label` is gone with it — the name now
   rides the default slot, i.e. .btn__label itself. */
.switcher-trigger {
  /* 40vw is the mobile half of the cap, and it is there to keep this port
     width-NEUTRAL rather than to fix anything. The toolbar (back / switcher /
     spacer / add-node, one non-wrapping row) already overflows a 390px
     viewport on origin/main: documentElement.scrollWidth 483 against
     clientWidth 390, measured at the merge-base. Making the name resolve
     (#4513) grows the trigger from the 155px "Select tree" placeholder to the
     full 240px cap, which would have pushed that to 568 — a pre-existing
     defect made 85px worse by a change that is otherwise a correctness fix.
     min() holds the phone width at ~156px, i.e. what the placeholder occupied,
     so the overflow stays exactly where this branch found it. The toolbar
     itself is the control that needs fixing, and not from inside this file. */
  max-width: min(240px, 40vw);
}

.switcher-trigger :deep(.btn__label) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trigger-arrow {
  font-size: var(--text-xs);
  color: var(--text-muted);
  transition: transform var(--transition-moderate);
}

.trigger-arrow.open {
  transform: rotate(180deg);
}

.switcher-dropdown {
  /* Dark card on a light page — declare the ink polarity so the DS's
     currentColor-relative components resolve light. Without it AspButton
     variant="ghost" mixes brand-primary-800 into DARK inherited ink and the
     row actions render at 1.08:1, i.e. invisible. See .timeline-filter. #4443 */
  color: var(--text-on-dark);
  position: absolute;
  top: calc(100% + var(--space-xs));
  left: 0;
  min-width: 260px;
  max-width: 320px;
  background-color: var(--surface-card);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-lg);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  z-index: 100;
  overflow: hidden;
}

.dropdown-list {
  max-height: 280px;
  overflow-y: auto;
  padding: var(--space-xs);
}

.dropdown-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background-color var(--transition-moderate);
}

.dropdown-item:hover {
  background-color: var(--surface-card-inner);
}

.dropdown-item.active {
  background-color: var(--surface-card-inner);
  border-left: 3px solid var(--brand-primary);
  padding-left: calc(var(--space-md) - 3px);
}

.item-name {
  color: var(--text-on-dark);
  font-size: var(--text-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.dropdown-item.active .item-name {
  color: var(--brand-primary);
  font-weight: 600;
}

.item-actions {
  display: flex;
  gap: var(--space-2xs);
  opacity: 0;
  transition: opacity var(--transition-moderate);
}

.dropdown-item:hover .item-actions {
  opacity: 1;
}

/* The rename/delete row actions are AspButton variant="ghost" size="icon" —
   DS-owned paint, hover and 44px square. Deliberately NOT restyled locally: a
   scoped rule here would reach the DS root element and override the size pin.
   The delete action loses its local red hover; destructive intent is carried
   by the AspTooltip label and the confirm dialog, not by a hover tint. */

.dropdown-empty {
  color: var(--text-muted);
  font-size: var(--text-sm);
  padding: var(--space-md);
  text-align: center;
}

.btn-new-tree {
  display: block;
  width: 100%;
  padding: var(--space-sm) var(--space-md);
  background: none;
  border: none;
  border-top: 1px solid var(--border-card);
  color: var(--brand-primary);
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  transition: background-color var(--transition-moderate);
}

.btn-new-tree:hover {
  background-color: var(--surface-card-inner);
}

/* Dialog styles */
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

.error-text {
  color: var(--feedback-error);
  font-size: var(--text-sm);
  margin-top: var(--space-sm);
}


</style>
