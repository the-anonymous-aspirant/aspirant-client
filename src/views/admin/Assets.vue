<template>
  <div class="assets-view page">
    <ApplicationHeader title="Assets" back-to="/admin" back-label="Admin" />
    <h2 class="page-subtitle">Files stored in asset storage</h2>

    <div class="toolbar">
      <div class="breadcrumbs">
        <span class="crumb" :class="{ active: currentPath === '' }" @click="navigateTo('')">Root</span>
        <template v-for="(segment, i) in pathSegments" :key="i">
          <span class="crumb-sep">/</span>
          <span class="crumb" :class="{ active: i === pathSegments.length - 1 }" @click="navigateTo(pathSegments.slice(0, i + 1).join('/'))">
            {{ segment }}
          </span>
        </template>
      </div>
      <div class="toolbar-actions">
        <!-- The page's one primary action, in the primary amber: green is a
             status colour (D8; system_3 #11010, UX walk AA8). A real button,
             so it is reached by Tab, which the old <label for> was not. -->
        <AspButton class="lone-primary" variant="primary" data-test="asset-upload" @click="$refs.fileInput.click()">Upload</AspButton>
        <input id="asset-upload" ref="fileInput" type="file" class="file-input-hidden" @change="onFileSelected" />
      </div>
    </div>

    <div v-if="message" :class="['message', message.type]">{{ message.text }}</div>

    <div v-if="uploading" class="upload-bar">
      <span>Uploading {{ uploadFileName }}...</span>
    </div>

    <div class="table-wrapper">
      <table>
        <thead>
          <tr>
            <th @click="sortTable('name')" class="sortable">
              Name {{ sortIndicator('name') }}
            </th>
            <th @click="sortTable('last_modified')" class="sortable">
              Modified {{ sortIndicator('last_modified') }}
            </th>
            <th @click="sortTable('size')" class="sortable">
              Size {{ sortIndicator('size') }}
            </th>
            <th @click="sortTable('content_type')" class="sortable">
              Type {{ sortIndicator('content_type') }}
            </th>
            <th class="col-actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="currentPath !== ''" class="row-folder" @click="navigateUp">
            <td colspan="5" class="folder-name">..</td>
          </tr>
          <tr v-for="folder in sortedFolders" :key="'d-' + folder" class="row-folder" @click="navigateTo(currentPath ? currentPath + '/' + folder : folder)">
            <td class="folder-name">{{ folder }}</td>
            <td></td>
            <td></td>
            <td></td>
            <td></td>
          </tr>
          <tr v-for="file in sortedFiles" :key="file.etag">
            <td class="file-name">{{ fileName(file.key) }}</td>
            <td>{{ formatDate(file.last_modified) }}</td>
            <td class="nowrap">{{ formatSize(file.size) }}</td>
            <td class="mono">{{ file.content_type }}</td>
            <td class="col-actions">
              <AspTooltip content="Download">
                <AspButton variant="ghost" size="icon" aria-label="Download" @click="downloadAsset(file)">
                  <span>&#8615;</span>
                </AspButton>
              </AspTooltip>
              <AspTooltip content="Delete">
                <AspButton variant="ghost" size="icon" aria-label="Delete" @click="confirmDelete(file)">
                  <span>&times;</span>
                </AspButton>
              </AspTooltip>
            </td>
          </tr>
          <tr v-if="sortedFolders.length === 0 && sortedFiles.length === 0">
            <td colspan="5" class="empty-state">No files in this folder</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="stats">{{ totalFiles }} files, {{ formatSize(totalSize) }} total</div>

    <!-- AspModal, not a hand-rolled scrim: this dialog had no role="dialog",
         no aria-modal, no focus containment and no Escape — as did all twelve
         overlays in the app (#4516). The panel is a DARK surface-setter in both
         themes, so anything below that paints its own background declares its
         own ink. -->
    <AspModal
      :open="Boolean(deleteTarget)"
      title="Delete asset?"
      size="sm"
      @update:open="(open) => (open ? null : cancelDelete())"
    >
      <!-- Test hook on the body: AspModal's root is a <Teleport>, so a
           fallthrough attribute has no element to land on. -->
      <div v-if="deleteTarget" data-testid="asset-delete-confirm">
        <p class="modal-path">{{ deleteTarget.key }}</p>
        <p>This cannot be undone.</p>
      </div>
      <template #footer>
        <AspButton variant="secondary" @click="cancelDelete">Cancel</AspButton>
        <AspButton variant="destructive" @click="deleteAsset">Delete</AspButton>
      </template>
    </AspModal>
  </div>
</template>

<script>
  import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
  import axios from 'axios';
  import { AspButton, AspModal, AspTooltip } from '@aspirant/design-system';
  import { overlayHistoryWatch } from '../../directives/overlayHistory.js';

  export default {
    components: { ApplicationHeader, AspButton, AspModal, AspTooltip },
    data() {
      return {
        assets: [],
        currentPath: '',
        sortKey: 'name',
        sortOrder: 'asc',
        message: null,
        uploading: false,
        uploadFileName: '',
        deleteTarget: null,
      };
    },
    created() {
      this.fetchAssets();
    },
    watch: {
      // Back closes the dialog rather than leaving the page (#4172). The
      // directive cannot bind to AspModal's teleported root, so the history
      // entry follows the state edge instead — see overlayHistory.js.
      deleteTarget: overlayHistoryWatch('cancelDelete'),
    },
    computed: {
      pathSegments() {
        return this.currentPath ? this.currentPath.split('/') : [];
      },
      currentEntries() {
        const prefix = this.currentPath ? this.currentPath + '/' : '';
        return this.assets.filter(a => a.key.startsWith(prefix));
      },
      foldersAndFiles() {
        const prefix = this.currentPath ? this.currentPath + '/' : '';
        const folders = new Set();
        const files = [];

        for (const asset of this.currentEntries) {
          const rest = asset.key.slice(prefix.length);
          const slashIndex = rest.indexOf('/');
          if (slashIndex !== -1) {
            folders.add(rest.slice(0, slashIndex));
          } else {
            files.push(asset);
          }
        }

        return { folders: [...folders].sort(), files };
      },
      sortedFolders() {
        return this.foldersAndFiles.folders;
      },
      sortedFiles() {
        const files = [...this.foldersAndFiles.files];
        return files.sort((a, b) => {
          let valA, valB;
          if (this.sortKey === 'name') {
            valA = this.fileName(a.key).toLowerCase();
            valB = this.fileName(b.key).toLowerCase();
          } else {
            valA = a[this.sortKey];
            valB = b[this.sortKey];
          }
          let result = 0;
          if (valA < valB) result = -1;
          else if (valA > valB) result = 1;
          return this.sortOrder === 'asc' ? result : -result;
        });
      },
      totalFiles() {
        return this.assets.length;
      },
      totalSize() {
        return this.assets.reduce((sum, a) => sum + a.size, 0);
      },
    },
    methods: {
      async fetchAssets() {
        try {
          const response = await axios.get('/api/assets');
          this.assets = response.data.assets || [];
        } catch (error) {
          this.showMessage('error', 'Failed to load assets');
        }
      },
      navigateTo(path) {
        this.currentPath = path;
      },
      navigateUp() {
        const segments = this.pathSegments;
        segments.pop();
        this.currentPath = segments.join('/');
      },
      fileName(key) {
        return key.split('/').pop();
      },
      sortTable(key) {
        if (this.sortKey === key) {
          this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc';
        } else {
          this.sortKey = key;
          this.sortOrder = 'asc';
        }
      },
      sortIndicator(key) {
        if (this.sortKey !== key) return '';
        return this.sortOrder === 'asc' ? '\u25B2' : '\u25BC';
      },
      formatDate(dateString) {
        return new Date(Date.parse(dateString)).toLocaleDateString();
      },
      formatSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
      },
      async onFileSelected(event) {
        const file = event.target.files[0];
        if (!file) return;

        this.uploading = true;
        this.uploadFileName = file.name;
        this.message = null;

        const uploadPath = this.currentPath ? this.currentPath + '/' + file.name : file.name;
        const formData = new FormData();
        formData.append('image', file);
        formData.append('path', uploadPath);

        try {
          await axios.post('/api/assets/upload', formData);
          this.showMessage('success', `Uploaded ${file.name}`);
          await this.fetchAssets();
        } catch (error) {
          this.showMessage('error', error.response?.data?.error?.message || 'Upload failed');
        } finally {
          this.uploading = false;
          event.target.value = '';
        }
      },
      downloadAsset(file) {
        // Same-origin fetch sends the server's HttpOnly auth_token cookie by
        // default; no Authorization header and no credentials option needed.
        fetch('/api/fetch-object/' + file.etag)
          .then(res => res.blob())
          .then(blob => {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = this.fileName(file.key);
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          })
          .catch(() => this.showMessage('error', 'Download failed'));
      },
      confirmDelete(file) {
        this.deleteTarget = file;
      },
      // One close path for every dismissal — Cancel, the ✕, a scrim press,
      // Escape and the Back gesture all land here, so all reach one state.
      cancelDelete() {
        this.deleteTarget = null;
      },
      async deleteAsset() {
        const file = this.deleteTarget;
        this.deleteTarget = null;

        try {
          await axios.delete('/api/assets', { params: { key: file.key } });
          this.showMessage('success', `Deleted ${this.fileName(file.key)}`);
          await this.fetchAssets();
        } catch (error) {
          this.showMessage('error', error.response?.data?.error?.message || 'Delete failed');
        }
      },
      showMessage(type, text) {
        this.message = { type, text };
        setTimeout(() => { this.message = null; }, 4000);
      },
    },
  };
</script>

<style scoped>
  /* The shell's .app-main carries the one gutter and .page the one title y
     (system_3 #9192, #9501): no root padding, no 100vh box (it scrolled 64 px
     past the content), nothing centred at page level (§3.114). */
  .assets-view {
    width: 100%;
    max-width: 1100px;
    margin: 0;
    color: var(--text-on-light);
  }

  .page-subtitle {
    color: var(--text-muted);
    font-weight: normal;
    margin-bottom: var(--space-lg);
  }

  /* Toolbar */
  .toolbar {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-md);
    margin-bottom: var(--space-md);
  }

  .breadcrumbs {
    display: flex;
    align-items: center;
    gap: var(--space-2xs);
    flex-wrap: wrap;
    font-size: var(--text-sm);
  }

  .crumb {
    cursor: pointer;
    padding: var(--space-2xs) var(--space-xs);
    border-radius: var(--radius-sm);
    color: var(--text-on-light);
    transition: background-color var(--transition-fast);
  }

  .crumb:hover {
    background-color: var(--border-subtle);
  }

  .crumb.active {
    font-weight: 600;
    color: var(--brand-primary-hover);
    cursor: default;
  }

  .crumb.active:hover {
    background-color: transparent;
  }

  .crumb-sep {
    color: var(--text-muted);
    font-size: var(--text-xs);
  }

  .toolbar-actions {
    display: flex;
    gap: var(--space-xs);
    flex-shrink: 0;
  }

  /* Buttons */
  .btn {
    padding: var(--space-xs) var(--space-md);
    border: none;
    border-radius: var(--radius-md);
    cursor: pointer;
    font-size: var(--text-sm);
    font-weight: 600;
    transition: filter var(--transition-fast), transform var(--transition-fast);
  }

  .btn:hover {
    filter: brightness(1.15);
    transform: translateY(-1px);
  }

  .file-input-hidden {
    display: none;
  }

  /* Messages */
  .message {
    width: 100%;
    padding: var(--space-xs) var(--space-md);
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    margin-bottom: var(--space-sm);
  }

  .message.success {
    background: var(--feedback-success-bg);
    color: var(--feedback-success-text);
  }

  .message.error {
    background: var(--feedback-error-bg);
    color: var(--feedback-error-text);
  }

  .upload-bar {
    width: 100%;
    padding: var(--space-xs) var(--space-md);
    background: var(--feedback-info-bg);
    color: var(--feedback-info-text);
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    margin-bottom: var(--space-sm);
  }

  /* Table */
  .table-wrapper {
    width: 100%;
    overflow-x: auto;
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  th,
  td {
    border: 1px solid var(--border-subtle);
    padding: var(--space-xs) var(--space-sm);
    text-align: left;
    font-size: var(--text-sm);
  }

  th {
    background-color: var(--surface-elevated);
    color: var(--text-on-light);
    font-weight: 600;
  }

  th.sortable {
    cursor: pointer;
    user-select: none;
    transition: background-color var(--transition-fast);
  }

  th.sortable:hover {
    background-color: var(--border-subtle);
  }

  .col-actions {
    width: 80px;
    text-align: center;
  }

  /* Rows */
  .row-folder {
    cursor: pointer;
  }

  .row-folder:hover td {
    background-color: rgba(255, 179, 0, 0.08);
  }

  .folder-name {
    font-weight: 600;
    color: var(--brand-primary-hover);
  }

  .folder-name::before {
    content: '\1F4C1  ';
  }

  .file-name::before {
    content: '\1F4C4  ';
  }

  .mono {
    font-family: monospace;
    font-size: var(--text-xs);
  }

  .nowrap {
    white-space: nowrap;
  }

  .empty-state {
    text-align: center;
    color: var(--text-muted);
    padding: var(--space-xl);
    font-style: italic;
  }

  /* The row actions are AspButton variant="ghost" size="icon" — the DS owns
     their paint, hover, focus ring and the 44px square target (§3.23 rule-4),
     so the former .btn-icon / .btn-download / .btn-delete rules are deleted
     rather than reduced. A scoped rule here would land on the DS root and
     override the component the port just adopted (#4323/#4324 measured that
     live). The resting --brand-accent / --feedback-error hues go with them;
     see the tone question filed from this task. */

  /* Stats */
  .stats {
    width: 100%;
    text-align: right;
    font-size: var(--text-xs);
    color: var(--text-muted);
    margin-top: var(--space-xs);
  }

  /* Delete dialog. The scrim, the panel, its radius, shadow, padding, title
     and the footer row are all AspModal's now — five local rules deleted
     (#4516). What remains is the one element that paints its own background.

     .modal-path SETS a surface, so it declares the ink that pairs with it. It
     did not before: the panel used to be --surface-elevated (light) and the
     chip inherited the page's dark ink by accident. AspModal's panel is
     --surface-card, DARK in both themes, so that inheritance now hands this
     light chip a light ink — the 1.00:1 shape from #4448.

     The ink is --text-on-fixed-light, NOT --text-on-light: that token flips
     with the theme (#424242 -> #e0e0e0) because it names the ink for the
     theme's light-ish surface, and this background is a fixed literal that
     does not flip with it. Measured, not reasoned: --text-on-light here read
     1.16:1 in dark. The literal itself is the older defect and outlives this
     task. */
  .modal-path {
    font-family: monospace;
    font-size: var(--text-xs);
    background: #f0f0f0;
    color: var(--text-on-fixed-light);
    padding: var(--space-xs);
    border-radius: var(--radius-sm);
    word-break: break-all;
  }



  @media (max-width: 768px) {

    .toolbar {
      flex-direction: column;
      align-items: flex-start;
    }

    th,
    td {
      padding: var(--space-2xs) var(--space-xs);
      font-size: var(--text-xs);
    }
  }
/* Below 640px "Upload" is a labelled button alone in its slot,
   so it takes the 44px touch target, at its natural width; unchanged from
   640px up (§3.99 as amended by system_3 #14491; UX walk AA:1, system_3
   #15184). */
@media (max-width: 639.98px) {
  .lone-primary {
    min-height: 44px;
  }
}
</style>
