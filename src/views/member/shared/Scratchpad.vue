<template>
  <div class="scratchpad-view page">
    <ApplicationHeader title="Scratchpad" back-to="/member" back-label="Member" />
    <p class="page-subtitle">
      A personal note that syncs live across every device you're logged in on.
    </p>

    <div class="scratchpad-card">
      <div class="scratchpad-card-header">
        <AspButton
          variant="link"
          type="button"
          class="scratchpad-copy-all"
          @click="copyAll"
        >
          {{ copied ? 'Copied!' : 'Copy all' }}
        </AspButton>
        <span class="scratchpad-status">{{ statusText }}</span>
      </div>
      <!-- The wrapper is parent-owned so its scoped rule (flex + padding) can
           reach it; AspTextarea's inheritAttrs:false delivers a class to the
           inner <textarea> past this file's scope id, so `scratchpad-editor`
           below is a locator for scratchpad.spec.ts, not a style hook. -->
      <div class="scratchpad-body">
        <AspTextarea
          v-model="text"
          class="scratchpad-editor"
          aria-label="Scratchpad"
          spellcheck="false"
          :rows="18"
          :max-rows="40"
          placeholder="Paste or type here — visible on every device you're logged in on. Stored in plain text on the server."
          @update:model-value="onInput"
        />
      </div>
    </div>
  </div>
</template>

<script>
import { AspTextarea, AspButton } from '@aspirant/design-system';
import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
import { getScratchpad, putScratchpad } from '../../../composables/useScratchpad.js';

// Cross-device sync tuning.
const SAVE_DEBOUNCE_MS = 500; // debounce a write after the last keystroke
const POLL_INTERVAL_MS = 1000; // pull remote changes ~1s

export default {
  components: { ApplicationHeader, AspTextarea, AspButton },
  data() {
    return {
      text: '',
      // lastKnown is the last value we know is in sync with the server (from a
      // GET or a confirmed PUT). The editor is "dirty" (the user is actively
      // typing unsaved changes) exactly when text !== lastKnown.
      lastKnown: '',
      lastKnownUpdatedAt: null,
      saving: false,
      loaded: false,
      error: null,
      saveTimer: null,
      pollTimer: null,
      copied: false,
      copiedTimer: null,
    };
  },
  computed: {
    dirty() {
      return this.text !== this.lastKnown;
    },
    statusText() {
      if (this.error) return this.error;
      if (!this.loaded) return 'Loading…';
      if (this.saving || this.dirty) return 'Saving…';
      return 'Saved';
    },
  },
  methods: {
    // On each edit, debounce a write. This never blocks the poll; the poll just
    // won't clobber the editor while dirty (see pollRemote).
    onInput() {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.save(), SAVE_DEBOUNCE_MS);
    },
    async save() {
      // Snapshot what we're sending so a keystroke landing mid-request doesn't
      // falsely mark us in sync with stale text.
      const sending = this.text;
      this.saving = true;
      this.error = null;
      try {
        const resp = await putScratchpad(sending);
        this.lastKnown = sending;
        this.lastKnownUpdatedAt = resp.updated_at;
      } catch (err) {
        this.error = err.response?.data?.error?.message || 'Save failed';
      } finally {
        this.saving = false;
      }
    },
    async pollRemote() {
      // Don't fight an in-flight write, and don't clobber active typing.
      if (this.saving || this.dirty) return;
      try {
        const resp = await getScratchpad();
        if (this.isNewer(resp.updated_at, this.lastKnownUpdatedAt)) {
          // Re-check dirtiness after the await — the user may have started
          // typing while the GET was in flight.
          if (this.saving || this.dirty) return;
          this.text = resp.text;
          this.lastKnown = resp.text;
          this.lastKnownUpdatedAt = resp.updated_at;
        }
      } catch (err) {
        // A 401 is handled globally (main.js interceptor); swallow transient
        // poll errors so a blip doesn't wipe the editor.
        if (err.response?.status !== 401) {
          this.error = null;
        }
      }
    },
    isNewer(a, b) {
      if (!a) return false;
      if (!b) return true;
      return new Date(a).getTime() > new Date(b).getTime();
    },
    async copyAll() {
      try {
        await navigator.clipboard.writeText(this.text);
      } catch {
        const textarea = document.createElement('textarea');
        textarea.value = this.text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      this.copied = true;
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => {
        this.copied = false;
      }, 2000);
    },
  },
  async mounted() {
    try {
      const resp = await getScratchpad();
      this.text = resp.text;
      this.lastKnown = resp.text;
      this.lastKnownUpdatedAt = resp.updated_at;
    } catch (err) {
      this.error = err.response?.data?.error?.message || 'Failed to load scratchpad';
    } finally {
      this.loaded = true;
    }
    this.pollTimer = setInterval(() => this.pollRemote(), POLL_INTERVAL_MS);
  },
  beforeUnmount() {
    clearTimeout(this.saveTimer);
    clearInterval(this.pollTimer);
    clearTimeout(this.copiedTimer);
    // Flush a pending edit so navigating away doesn't drop the last change.
    if (this.dirty) this.save();
  },
};
</script>

<style scoped>
/* Match the member tool-page vocabulary (#4220): flow inside the router content
   area as a .page (the shell's gutter, nothing centred, #9501, §3.121) with
   <h1> + .page-subtitle, and shell the editor in a token-styled card. The
   900px cap is the reading width, held at the gutter (§3.114). Replaces the
   previous position:fixed full-bleed layout that read as a one-off. */
.scratchpad-view {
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
  margin-bottom: var(--space-md);
}

.scratchpad-card {
  display: flex;
  flex-direction: column;
  /* The card used to stretch (flex: 1, min-height: 60vh) so the bleed editor
     could fill it. AspTextarea sizes itself by rows, so the card hugs the
     field now — the #4478 evidence set showed the stretch as a dark void under
     the field. */
  background-color: var(--surface-card);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.scratchpad-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-xs) var(--space-md);
  border-bottom: 1px solid var(--border-card);
  flex-shrink: 0;
  /* --surface-card is dark in both themes (Constellations.vue, Translator.vue
     carry the same note); the status span and the link-variant copy button
     both read `color: inherit`/`currentColor`, so the fix is one declaration
     here rather than one per child. Pre-existing: .scratchpad-status was
     already unreadable against this background before this diff touched it. */
  color: var(--text-on-dark);
}

.scratchpad-status {
  color: var(--text-muted);
  font-size: var(--text-xs);
}

/* The editor was a borderless, transparent textarea bleeding to the card edge.
   It is AspTextarea now, which paints its own box (--surface-elevated fill,
   --text-body ink, --border-control boundary, placeholder ink) and grows to
   content between its rows floor and maxRows ceiling; the card keeps the frame
   and this wrapper keeps the field off the card edge. Layout only. */
.scratchpad-body {
  padding: var(--space-md);
}

/* Typeface is the one thing that stays this file's call: a scratchpad takes
   pasted plain text, and the fixed advance keeps columns as they were pasted.
   :deep() because the real <textarea> sits past this file's scope id. */
.scratchpad-body :deep(.field__textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
</style>
