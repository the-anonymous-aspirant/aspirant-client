<template>
  <AspModal :open="open" title="Receipt" size="md" @update:open="onOpenChange">
    <div class="receipt-dialog" data-test="receipt-dialog">
      <p v-if="expenseLabel" class="receipt-dialog__lead">{{ expenseLabel }}</p>

      <p v-if="state === 'loading'" class="muted" data-test="receipt-loading">Loading…</p>

      <template v-else>
        <div v-if="state === 'set'" class="receipt-preview" data-test="receipt-preview">
          <img v-if="previewKind === 'image'" :src="previewUrl" alt="The attached receipt" data-test="receipt-preview-image" />
          <!-- A PDF iframe needs a blob: URL, never the API URL directly: that
               route answers Content-Disposition attachment, which makes an
               <iframe src> download instead of preview (memory slug
               pdf-attachment-iframe-preview-needs-blob-url). Headless
               Chromium has no built-in PDF viewer, so this screenshots blank
               there -- that is expected, not a bug. -->
          <iframe v-else-if="previewKind === 'pdf'" :src="previewUrl" title="The attached receipt" class="receipt-preview__pdf" data-test="receipt-preview-pdf" />
          <p v-else class="muted receipt-preview__none" data-test="receipt-preview-unavailable">Preview not available. Use Download to open it.</p>
        </div>
        <p v-else-if="state === 'none'" class="muted" data-test="receipt-none">No receipt attached.</p>
        <!-- A failed read is said as failed, with "Try again" and no "Attach
             receipt": a pick would replace a file the dialog never showed
             (system_3 #12316 rulings 6 and 7). -->
        <div v-else-if="state === 'error'" class="receipt-dialog__unread">
          <p class="receipt-dialog__error refusal" role="alert" data-test="receipt-read-error">The receipt could not be loaded.</p>
          <AspButton variant="secondary" size="sm" type="button" data-test="receipt-retry" @click="load">Try again</AspButton>
        </div>

        <input
          ref="fileInput"
          type="file"
          accept="image/png,image/jpeg,application/pdf"
          class="receipt-dialog__input"
          tabindex="-1"
          aria-hidden="true"
          data-test="receipt-file-input"
          @change="onFileSelected"
        />
        <div v-if="state !== 'error'" class="receipt-dialog__actions">
          <AspButton
            variant="secondary"
            size="sm"
            type="button"
            :loading="attaching"
            ref="attachButton"
            data-test="receipt-attach"
            @click="$refs.fileInput.click()"
          >
            {{ state === 'set' ? 'Replace receipt' : 'Attach receipt' }}
          </AspButton>
          <AspButton
            v-if="state === 'set'"
            variant="secondary"
            size="sm"
            type="button"
            :loading="downloading"
            data-test="receipt-download"
            @click="download"
          >
            Download
          </AspButton>
          <AspButton
            v-if="state === 'set'"
            :variant="confirmingRemove ? 'destructive' : 'ghost'"
            size="sm"
            type="button"
            :loading="removing"
            ref="removeButton"
            data-test="receipt-remove"
            @click="remove"
          >
            {{ confirmingRemove ? 'Remove this receipt' : 'Remove' }}
          </AspButton>
        </div>
        <!-- A download that fails says so beside its button (#12316 ruling 7). -->
        <p v-if="downloadError" class="receipt-dialog__error refusal" role="alert" data-test="receipt-download-error">{{ downloadError }}</p>
        <p v-if="state !== 'error'" class="receipt-dialog__hint">PDF, PNG or JPEG, up to 5 MB.</p>
        <p v-if="errorMsg && state !== 'error'" class="receipt-dialog__error refusal" role="alert" data-test="receipt-error">{{ errorMsg }}</p>
      </template>
    </div>
    <template #footer>
      <ModalActions>
        <AspButton variant="secondary" @click="onOpenChange(false)">Close</AspButton>
      </ModalActions>
    </template>
  </AspModal>
</template>

<script>
  import { AspButton, AspModal } from '@aspirant/design-system';
  import ModalActions from './ModalActions.vue';
  import { unsentGuard } from './unsentGuard.js';
  import { focusAfterRefusal, focusIfDropped } from './refusalFocus.js';
  import { deleteExpenseReceipt, downloadBlob, errorOf, expenseReceiptUrl, getExpenseReceiptBlob, uploadExpenseReceipt } from './api.js';
  import { latestRead } from './latestRead.js';
  import { refusalOf } from './refusals.js';
  import { ArmedPress } from './armedPress.js';
  import { pickRefusal } from './pickedFile.js';

  // Only these exact types are ever previewed, and the blob is rebuilt with
  // that type (security review c65957 on #10623): a blob: document runs in
  // the app's own origin, and the server's sandbox CSP stays on the HTTP
  // response, so a 200 of any other type -- a proxy page, an SPA fallback --
  // must never become an iframe here. Anything else is Download only.
  const PREVIEW_KINDS = { 'image/png': 'image', 'image/jpeg': 'image', 'application/pdf': 'pdf' };

  // Attach, view and remove the one receipt a work expense can carry
  // (system_3 #10602/#10603), mirroring ProfileEditor's logo upload affordance
  // (same file-input + AspButton pattern), but applied at once rather than
  // staged: a receipt isn't part of the expense form, it's its own small
  // record, so Attach/Replace/Remove each call the server immediately.
  export default {
    name: 'ExpenseReceiptDialog',
    components: { AspButton, AspModal, ModalActions },
    // Only for Back (system_3 #11669, §3.166): this dialog holds no input, so
    // its value never changes, nothing is ever unsent, and every exit,
    // Back included, closes at once.
    mixins: [unsentGuard],
    props: {
      open: { type: Boolean, default: false },
      expenseId: { type: Number, default: null },
      expenseLabel: { type: String, default: '' },
    },
    emits: ['update:open', 'changed'],
    data() {
      return {
        state: 'loading', // 'loading' | 'none' | 'set' | 'error'
        previewUrl: '',
        previewKind: '', // 'image' | 'pdf' | '' (no preview, Download only)
        attaching: false,
        removing: false,
        confirmingRemove: false,
        errorMsg: '',
        downloading: false,
        downloadError: '',
      };
    },
    created() {
      // The armed Remove (armedPress.js, system_3 #12313).
      this.removeArm = new ArmedPress(() => (this.confirmingRemove = false));
      // Only the latest read's answer or failure is used (system_3 #12320).
      this.receiptRead = latestRead();
    },
    watch: {
      confirmingRemove(on) {
        if (!on) this.removeArm.disarm();
      },
      open(isOpen) {
        if (isOpen) this.load();
        else {
          // A read or a remove still on its way is for an expense no longer
          // open: it may finish, but it no longer speaks on this screen, and
          // its spinner does not stay on the next expense's Remove.
          this.receiptRead.cancel();
          this.removing = false;
          this.clearPreview();
        }
      },
    },
    beforeUnmount() {
      this.removeArm.disarm();
      this.receiptRead.cancel();
      this.clearPreview();
    },
    methods: {
      async load() {
        this.state = 'loading';
        this.errorMsg = '';
        this.downloadError = '';
        this.confirmingRemove = false;
        this.clearPreview();
        const current = this.receiptRead.start();
        try {
          const { blob, contentType } = await getExpenseReceiptBlob(this.expenseId);
          // An answer for an expense closed since, or overtaken by a newer
          // read, is dropped (system_3 #12320 ruling 1).
          if (!current()) return;
          const type = String(contentType || '').split(';')[0].trim().toLowerCase();
          this.previewKind = PREVIEW_KINDS[type] || '';
          if (this.previewKind) this.previewUrl = URL.createObjectURL(new Blob([blob], { type }));
          this.state = 'set';
        } catch (err) {
          // A late failure is dropped the same way: a late 404 for another
          // expense must not read "No receipt attached." here (review point 3).
          if (!current()) return;
          if (err && err.response && err.response.status === 404) {
            this.state = 'none';
          } else {
            this.state = 'error';
            this.errorMsg = errorOf(err).message;
          }
        }
      },
      clearPreview() {
        if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
        this.previewUrl = '';
        this.previewKind = '';
      },
      onOpenChange(isOpen) {
        this.$emit('update:open', isOpen);
      },
      closeNow() {
        this.$emit('update:open', false);
      },
      unsentValue() {
        return null;
      },
      async onFileSelected(event) {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        // Checked at the pick, as the expense dialog checks its receipt, so a
        // wrong or oversized file is refused here with its own line, not sent
        // (system_3 #12304 ruling 4). The receipt on file stays as it was.
        const refusal = await pickRefusal(file, 'receipt');
        if (refusal) {
          this.errorMsg = refusal;
          return;
        }
        this.attaching = true;
        this.errorMsg = '';
        try {
          await uploadExpenseReceipt(this.expenseId, file);
          this.$emit('changed');
          await this.load();
        } catch (err) {
          this.errorMsg = refusalOf(errorOf(err), { form: 'receipt' }).text;
        } finally {
          this.attaching = false;
          // An act inside the dialog keeps focus in it (system_3 #12303
          // ruling 4): the reload unmounts the buttons, and the browser
          // drops focus to the page. It goes to the same button, which now
          // reads "Replace receipt" (or still "Attach receipt" on a refusal).
          focusAfterRefusal(this, 'attachButton');
        }
      },
      async remove(event) {
        if (!this.confirmingRemove) {
          this.confirmingRemove = true;
          this.removeArm.arm(event);
          return;
        }
        if (!this.removeArm.answers(event)) return;
        this.removeArm.disarm();
        // The remove is now the newest word on this receipt: any read sent
        // before it is stale, and so is the remove once the dialog closes or
        // reads again (system_3 #12320, design ack c86924).
        const current = this.receiptRead.start();
        this.removing = true;
        this.errorMsg = '';
        try {
          await deleteExpenseReceipt(this.expenseId);
          // The write counts whatever is on screen now: the list refreshes.
          this.$emit('changed');
          if (!current()) return;
          this.state = 'none';
          this.clearPreview();
          // "Remove" is gone with the receipt; focus goes to "Attach
          // receipt" (system_3 #12303 ruling 4).
          focusAfterRefusal(this, 'attachButton');
        } catch (err) {
          if (!current()) return;
          this.errorMsg = refusalOf(errorOf(err), { form: 'receipt' }).text;
          focusIfDropped(this, ['removeButton', 'attachButton']);
        } finally {
          if (current()) {
            this.removing = false;
            this.confirmingRemove = false;
          }
        }
      },
      // Awaited, so a failure is said (system_3 #12316 ruling 7).
      async download() {
        if (this.downloading) return;
        this.downloading = true;
        this.downloadError = '';
        try {
          await downloadBlob(expenseReceiptUrl(this.expenseId), 'Beleg');
        } catch {
          this.downloadError = 'The receipt could not be downloaded. Try again.';
        } finally {
          this.downloading = false;
        }
      },
    },
  };
</script>

<style scoped>
  .receipt-dialog__unread {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-xs);
  }

  .receipt-dialog {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }

  .receipt-dialog__lead {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .muted {
    color: var(--text-muted);
    margin: 0;
  }

  .receipt-preview {
    display: flex;
    justify-content: center;
    background: var(--surface-subtle, transparent);
    border: 1px solid var(--border-subtle, currentColor);
    border-radius: var(--radius-md, 6px);
    overflow: hidden;
    min-height: 120px;
  }

  .receipt-preview img {
    max-width: 100%;
    max-height: 320px;
    object-fit: contain;
  }

  .receipt-preview__none {
    align-self: center;
    padding: var(--space-md);
  }

  .receipt-preview__pdf {
    width: 100%;
    height: 320px;
    border: none;
  }

  .receipt-dialog__input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    overflow: hidden;
  }

  .receipt-dialog__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }

  .receipt-dialog__hint {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .receipt-dialog__error {
    margin: 0;
  }
</style>
