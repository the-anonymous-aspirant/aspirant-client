<template>
  <AspModal :open="open" title="Check before export" size="md" @update:open="$emit('update:open', $event)">
    <div class="validation" data-test="validation-screen">
      <p v-if="state === 'checking'" role="status">Checking the invoices…</p>
      <p v-else-if="state === 'failed'" class="error refusal" role="alert">{{ error }}</p>

      <template v-else-if="report">
        <template v-if="report.violations.length">
          <p class="lead" data-test="validation-blocked">
            The export is blocked: {{ report.violations.length }}
            problem{{ report.violations.length === 1 ? '' : 's' }} found. Fix them first.
          </p>
          <ul class="findings findings--violations refusal" data-test="validation-violations">
            <li v-for="(v, i) in report.violations" :key="'v' + i">{{ v.message }}</li>
          </ul>
        </template>
        <template v-else-if="report.warnings.length">
          <!-- Nothing downloads until Download anyway is pressed, and the screen
               stays open after it, so the lead says which side of that it is on
               (system_3 #9989, from #9964). -->
          <p class="lead" data-test="validation-warned">
            <template v-if="downloaded">The download has started.</template>
            <template v-else>Nothing has downloaded yet: Download anyway sends the file.</template>
            The data passes every rule, with these warnings:
          </p>
          <ul class="findings" data-test="validation-warnings">
            <li v-for="(w, i) in report.warnings" :key="'w' + i">{{ w.message }}</li>
          </ul>
        </template>
        <!-- A success line goes when its download fails (system_3 #12298
             ruling 4): the check passed, the download did not start. -->
        <p v-else class="lead" data-test="validation-ok">
          The data passes every check.<template v-if="!downloadError"> The download has started.</template>
        </p>
      </template>
    </div>

    <template #footer>
      <!-- A failed download is said above the buttons, in view however
           long the list (system_3 #12298 ruling 2), and the line's "Run the
           check again" is a button beside it, as after a failed check. -->
      <ModalActions :refusal="downloadError" refusal-test="download-error">
        <AspButton variant="secondary" @click="$emit('update:open', false)">Close</AspButton>
        <AspButton
          v-if="state === 'failed' || downloadError"
          ref="recheckButton"
          variant="secondary"
          :disabled="downloading"
          data-test="validation-recheck"
          @click="check"
        >
          Run the check again
        </AspButton>
        <AspButton
          v-if="report && !report.violations.length && report.warnings.length"
          ref="downloadButton"
          :loading="downloading"
          data-test="validation-download-anyway"
          @click="download"
        >
          Download anyway
        </AspButton>
      </ModalActions>
    </template>
  </AspModal>
</template>

<script>
  import { AspButton, AspModal } from '@aspirant/design-system';
  import ModalActions from './ModalActions.vue';
  import { unsentGuard } from './unsentGuard.js';
  import { downloadBlob, errorOf, getValidation } from './api.js';
  import { latestRead } from './latestRead.js';
  import { refusalOf } from './refusals.js';

  // The export/image route's own refusals (aspirant-server #13292).
  const EXPORT_IMAGE_CODES = new Set(['cannot_fit', 'busy', 'too_many_pages', 'unreadable_pdf']);
  import { focusAfterRefusal } from './refusalFocus.js';

  // Every export runs the §5 integrity check first (spec §5): violations
  // block it and are listed here, warnings are shown and may be accepted.
  // The server refuses an export with violations too; this screen says why
  // before anyone gets a 409.
  export default {
    name: 'ValidationScreen',
    components: { AspButton, AspModal, ModalActions },
    // Only for Back (system_3 #11669, §3.166): this screen holds no input, so
    // nothing is ever unsent, and every exit, Back included, closes at once.
    mixins: [unsentGuard],
    props: {
      open: { type: Boolean, default: false },
      url: { type: String, required: true },
      filename: { type: String, required: true },
      // A picture choice for the file, exportFormat.js's { format, size }, or
      // null for the file as it is (system_3 #13293). The check runs first
      // either way.
      as: { type: Object, default: null },
    },
    // `downloading` and `download-failed` let the page that opened this screen
    // hold its own state while the file downloads, and keep the reason after
    // the screen closes (system_3 #9960).
    emits: ['update:open', 'downloading', 'download-failed'],
    data() {
      return { state: 'idle', report: null, error: '', downloading: false, downloaded: false, downloadError: '' };
    },
    // Made before the immediate `open` watcher first runs (system_3 #13701).
    beforeCreate() {
      this.checkRead = latestRead();
    },
    watch: {
      open: {
        immediate: true,
        handler(isOpen) {
          if (isOpen) this.check();
          // A check still on its way belongs to a screen no longer open.
          else this.checkRead.cancel();
        },
      },
    },
    beforeUnmount() {
      this.checkRead.cancel();
    },
    methods: {
      closeNow() {
        this.$emit('update:open', false);
      },
      unsentValue() {
        return null;
      },
      // Only the newest check's answer is used: a late one for a screen that
      // was closed, or opened again, sets nothing and never starts a download
      // (system_3 #13701).
      async check() {
        const current = this.checkRead.start();
        this.state = 'checking';
        this.report = null;
        this.downloaded = false;
        this.downloadError = '';
        try {
          const report = await getValidation();
          if (!current()) return;
          this.report = report;
          this.state = 'done';
          if (!this.report.violations.length && !this.report.warnings.length) await this.download();
        } catch (err) {
          if (!current()) return;
          this.state = 'failed';
          this.error = errorOf(err).message;
        }
      },
      // Each event names the file it is about, so the page that opened this
      // screen keeps a download's state with that download, whatever is on
      // screen when it ends (system_3 #12322 ruling 6).
      async download() {
        const url = this.url;
        this.downloading = true;
        this.downloaded = false;
        this.downloadError = '';
        this.$emit('downloading', true, url);
        try {
          await downloadBlob(this.url, this.filename, this.as);
          this.downloaded = true;
        } catch (err) {
          // The server's own reason when it gave one (a refused invoice names
          // itself), else the generic line.
          const d = errorOf(err);
          const { code, message } = d;
          // Making the pictures was refused (#13293): the client's own line,
          // which says what to choose instead.
          this.downloadError = EXPORT_IMAGE_CODES.has(code)
            ? refusalOf(d, { form: 'export' }).text
            : code
              ? message
              : 'The export was refused or did not arrive. Run the check again.';
          this.$emit('download-failed', this.downloadError, url);
          // Back on "Download anyway" when ze pressed it, else on the button
          // that can fix it (system_3 #12298 ruling 3).
          focusAfterRefusal(this, this.$refs.downloadButton ? 'downloadButton' : 'recheckButton');
        } finally {
          this.downloading = false;
          this.$emit('downloading', false, url);
        }
      },
    },
  };
</script>

<style scoped>
  .validation {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .lead {
    margin: 0;
  }

  .findings {
    margin: 0;
    padding-left: var(--space-lg);
  }
</style>
