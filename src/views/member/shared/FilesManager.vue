<template>
  <div class="files-manager page">
    <ApplicationHeader title="Files" back-to="/member" back-label="Member" />
    <h2 class="page-subtitle">Upload, download, and share files</h2>

    <!-- Admin storage usage panel -->
    <div v-if="isAdmin && storageUsage" class="storage-panel">
      <h3>Storage Usage</h3>
      <p class="storage-total">
        Total: {{ formatSize(storageUsage.total_size) }} across {{ storageUsage.total_files }} files
      </p>
      <AspDataTable
        class="storage-table"
        :columns="storageColumns"
        :rows="storageUsage.folders"
        row-key="name"
      >
        <template #cell-size="{ row }">{{ formatSize(row.total_size) }} / {{ formatSize(folderLimit(row.name)) }}</template>
      </AspDataTable>
    </div>

    <!-- as="radiogroup", not "tabs": both members drive the SAME file list —
         there is no per-member panel to name, so this is a source filter, not
         a tab pattern. switchTab does more than assign (it clears the path and
         the pending folder name, then refetches), so it stays as the
         update:modelValue handler rather than collapsing into v-model. -->
    <div class="tabs">
      <AspSegmented
        :options="tabOptions"
        :model-value="activeTab"
        aria-label="File source"
        @update:model-value="switchTab"
      />
    </div>

    <!-- Breadcrumb navigation -->
    <div v-if="currentPath" class="breadcrumbs">
      <span class="breadcrumb-link" @click="navigateTo('')">Root</span>
      <span v-for="(segment, index) in pathSegments" :key="index">
        <span class="breadcrumb-separator"> &gt; </span>
        <span
          class="breadcrumb-link"
          :class="{ 'breadcrumb-current': index === pathSegments.length - 1 }"
          @click="navigateTo(pathSegments.slice(0, index + 1).join('/'))"
        >{{ segment }}</span>
      </span>
    </div>

    <div class="upload-section">
      <!-- The house button opens the hidden input (UX walk AM9, system_3
           #11027): the hand-styled label was white on pale blue, 2.2:1. -->
      <input
        id="file-input"
        ref="fileInput"
        type="file"
        multiple
        class="file-input-hidden"
        @change="onFileSelected"
      />
      <AspButton variant="secondary" data-test="files-choose" @click="$refs.fileInput.click()">Choose files</AspButton>
      <span v-if="selectedFiles.length === 1" class="selected-filename">{{ selectedFiles[0].name }}</span>
      <span v-else-if="selectedFiles.length > 1" class="selected-filename">{{ selectedFiles.length }} files selected</span>
      <AspButton
        v-if="selectedFiles.length > 0"
        variant="primary"
        :disabled="uploading"
        data-test="files-upload"
        @click="uploadFiles"
      >
        {{ uploading ? uploadLabel : 'Upload' }}
      </AspButton>
      <AspButton variant="secondary" @click="showNewFolderInput = !showNewFolderInput">
        New Folder
      </AspButton>
    </div>

    <!-- New folder input -->
    <div v-if="showNewFolderInput" class="new-folder-section">
      <div class="folder-name-field">
        <!-- `text`, not `search`: this names a folder, it does not search for
             one, so the leading magnifier would be a lie about what the field
             does. @keyup.enter rides $attrs onto the inner <input>. -->
        <AspInput
          v-model="newFolderName"
          placeholder="Folder name"
          @keyup.enter="createFolder"
        />
      </div>
      <AspButton variant="primary" @click="createFolder">Create</AspButton>
      <AspButton variant="secondary" @click="showNewFolderInput = false; newFolderName = ''">Cancel</AspButton>
    </div>

    <div v-if="error" class="error-message">{{ error }}</div>
    <div v-if="success" class="success-message">{{ success }}</div>
    <!-- Each upload's outcome, one line a file (system_3 #15417): a failure
         says why, a success gives the sha256 the server computed over the
         stored bytes, to compare with `sha256sum` on the original. -->
    <ul v-if="uploadFailures.length" class="error-message upload-outcomes" data-test="files-upload-failures">
      <li v-for="f in uploadFailures" :key="f.name">{{ f.name }}: {{ f.reason }}</li>
    </ul>
    <ul v-if="uploadResults.length" class="success-message upload-outcomes" data-test="files-upload-results">
      <li v-for="r in uploadResults" :key="r.filename">
        {{ r.filename }} ({{ formatSize(r.size) }}) sha256 <code class="sha256">{{ r.sha256 }}</code>
      </li>
    </ul>

    <div v-if="loading" class="loading">Loading files...</div>

    <div v-else-if="files.length === 0 && !currentPath" class="empty-state">
      No files yet. Upload one to get started.
    </div>

    <div v-else-if="files.length === 0 && currentPath" class="empty-state">
      This folder is empty.
    </div>

    <table v-else class="files-table">
      <thead>
        <tr>
          <th>Name</th>
          <th>Size</th>
          <th>Modified</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="file in files"
          :key="file.name"
          :class="{ 'folder-row': file.is_dir }"
          @click="file.is_dir ? openFolder(file.name) : null"
        >
          <td>{{ file.is_dir ? '\uD83D\uDCC1 ' : '' }}{{ file.name }}</td>
          <td>{{ file.is_dir ? 'Folder' : formatSize(file.size) }}</td>
          <td>{{ formatDate(file.mod_time) }}</td>
          <td class="actions-cell" @click.stop>
            <!-- A link, not a fetch (system_3 #15417): the browser streams the
                 file to disk with the session cookie, where reading it into a
                 blob first held a multi-GB file in memory. -->
            <AspButton
              v-if="!file.is_dir"
              variant="secondary"
              size="sm"
              :href="downloadUrl(file.name)"
              :download="file.name"
              data-test="files-download"
            >
              Download
            </AspButton>
            <AspButton
              v-if="activeTab === 'my' || (activeTab === 'shared' && isAdmin)"
              variant="destructive"
              size="sm"
              @click="deleteFile(file.name, file.is_dir)"
            >
              Delete
            </AspButton>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script>
  import { AspButton, AspInput, AspSegmented } from '@aspirant/design-system';
  import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
  import axios from 'axios';
  import { AspDataTable } from '@aspirant/design-system';
  import { uploadInParts, uploadEmpty, uploadErrorReason } from './filesUpload.js';

  export default {
    name: 'FilesManager',
    components: {
      ApplicationHeader,
      AspButton,
      AspInput,
      AspDataTable,
      AspSegmented,
    },
    data() {
      return {
        // AspSegmented members for the file-source filter (#4448).
        tabOptions: [
          { value: 'my', label: 'My Files' },
          { value: 'shared', label: 'Shared Files' },
        ],
        // sortable:false — the native storage table had no sort; preserve parity.
        storageColumns: [
          { key: 'name', label: 'Folder', sortable: false },
          { key: 'file_count', label: 'Files', sortable: false },
          { key: 'size', label: 'Size', sortable: false },
        ],
        activeTab: 'my',
        files: [],
        selectedFiles: [],
        uploadProgress: 0,
        uploadBytes: 0,
        uploadTotal: 0,
        uploadResults: [],
        uploadFailures: [],
        uploading: false,
        loading: false,
        error: '',
        success: '',
        storageUsage: null,
        currentPath: '',
        newFolderName: '',
        showNewFolderInput: false,
      };
    },
    computed: {
      isAdmin() {
        return (localStorage.getItem('user_role') || '').toLowerCase() === 'admin';
      },
      uploadLabel() {
        const count = this.selectedFiles.length > 1 ? ` ${this.uploadProgress}/${this.selectedFiles.length}:` : '';
        const pct = this.uploadTotal ? Math.floor((this.uploadBytes / this.uploadTotal) * 100) : 0;
        return `Uploading${count} ${this.formatSize(this.uploadBytes)} of ${this.formatSize(this.uploadTotal)} (${pct}%)`;
      },
      pathSegments() {
        if (!this.currentPath) return [];
        return this.currentPath.split('/').filter(Boolean);
      },
    },
    methods: {
      pathParam() {
        return this.currentPath ? `?path=${encodeURIComponent(this.currentPath)}` : '';
      },
      switchTab(tab) {
        this.activeTab = tab;
        this.currentPath = '';
        this.showNewFolderInput = false;
        this.newFolderName = '';
        this.loadFiles();
      },
      navigateTo(path) {
        this.currentPath = path;
        this.loadFiles();
      },
      openFolder(name) {
        this.currentPath = this.currentPath ? this.currentPath + '/' + name : name;
        this.loadFiles();
      },
      async loadFiles() {
        this.error = '';
        this.loading = true;
        try {
          const base = this.activeTab === 'my' ? '/api/files/list' : '/api/files/shared/list';
          const response = await axios.get(base + this.pathParam());
          this.files = response.data.data || [];
        } catch (err) {
          this.error = 'Failed to load files';
          this.files = [];
        } finally {
          this.loading = false;
        }
      },
      async loadStorageUsage() {
        if (!this.isAdmin) return;
        try {
          const response = await axios.get('/api/files/usage');
          this.storageUsage = response.data.data;
        } catch (err) {
          console.error('Failed to load storage usage:', err);
        }
      },
      folderLimit(folderName) {
        if (!this.storageUsage) return 0;
        if (folderName === 'Shared') return this.storageUsage.max_shared;
        return this.storageUsage.max_per_user;
      },
      onFileSelected(event) {
        this.selectedFiles = Array.from(event.target.files);
        this.error = '';
        this.success = '';
        this.uploadResults = [];
        this.uploadFailures = [];
      },
      async uploadFiles() {
        if (this.selectedFiles.length === 0) return;
        this.uploading = true;
        this.uploadProgress = 0;
        this.error = '';
        this.success = '';
        this.uploadResults = [];
        this.uploadFailures = [];
        const where = { scope: this.activeTab, path: this.currentPath };
        // One file at a time, so the progress line is one file's bytes.
        for (const file of this.selectedFiles) {
          this.uploadProgress++;
          this.uploadBytes = 0;
          this.uploadTotal = file.size;
          try {
            const result = file.size === 0
              ? await uploadEmpty(file, where)
              : await uploadInParts(file, where, {
                onProgress: (sent, total) => {
                  this.uploadBytes = sent;
                  this.uploadTotal = total;
                },
              });
            this.uploadResults.push(result);
          } catch (err) {
            this.uploadFailures.push({ name: file.name, reason: uploadErrorReason(err) });
          }
        }
        this.selectedFiles = [];
        const input = document.getElementById('file-input');
        if (input) input.value = '';
        this.uploading = false;
        await this.loadFiles();
        await this.loadStorageUsage();
      },
      downloadUrl(filename) {
        const prefix = this.activeTab === 'my' ? '/api/files/download/' : '/api/files/shared/download/';
        return prefix + encodeURIComponent(filename) + this.pathParam();
      },
      async deleteFile(filename, isDir = false) {
        this.error = '';
        this.success = '';
        if (isDir) {
          if (!confirm(`Delete folder "${filename}" and all its contents? This cannot be undone.`)) {
            return;
          }
        }
        try {
          const prefix = this.activeTab === 'shared' ? '/api/files/shared/delete/' : '/api/files/delete/';
          const pathQuery = this.pathParam();
          const recursiveParam = isDir ? (pathQuery ? '&recursive=true' : '?recursive=true') : '';
          await axios.delete(`${prefix}${encodeURIComponent(filename)}${pathQuery}${recursiveParam}`);
          this.success = 'Deleted successfully';
          await this.loadFiles();
          await this.loadStorageUsage();
        } catch (err) {
          const msg = err.response?.data?.error;
          this.error = msg || 'Failed to delete';
        }
      },
      async createFolder() {
        if (!this.newFolderName.trim()) return;
        this.error = '';
        this.success = '';
        try {
          const endpoint = this.activeTab === 'my' ? '/api/files/folder' : '/api/files/shared/folder';
          await axios.post(endpoint, { name: this.newFolderName.trim(), path: this.currentPath });
          this.success = 'Folder created';
          this.newFolderName = '';
          this.showNewFolderInput = false;
          await this.loadFiles();
        } catch (err) {
          const msg = err.response?.data?.error;
          this.error = msg || 'Failed to create folder';
        }
      },
      formatSize(bytes) {
        if (!bytes || bytes === 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(1024));
        return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
      },
      formatDate(isoString) {
        if (!isoString) return '';
        const d = new Date(isoString);
        return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      },
    },
    mounted() {
      this.loadFiles();
      this.loadStorageUsage();
    },
  };
</script>

<style scoped>
  /* The gutter is the shell's (.page, #9501, §3.121); this root adds no
     padding, no 100vh and no centring. The 900px cap is the reading width,
     held at the gutter, not centred (§3.114). */
  .files-manager {
    display: flex;
    flex-direction: column;
    max-width: 900px;
    margin: 0;
  }

  .files-manager h2 {
    margin-bottom: var(--space-xl);
  }

  /* Storage usage panel (admin) */
  .storage-panel {
    width: 100%;
    background-color: var(--surface-card);
    border: 2px solid var(--border-card);
    border-radius: var(--radius-xl);
    padding: var(--space-xl);
    margin-bottom: var(--space-xl);
    text-align: left;
    /* Dark card surface: declare the ink here so the nested AspDataTable — which
       inherits `color` rather than setting an absolute ink — renders legibly. */
    color: var(--text-on-dark);
  }

  /* Top separation from the storage-total line (the native table carried this
     via the shared `table` margin, which no longer reaches AspDataTable). */
  .storage-table {
    margin-top: var(--space-lg);
  }

  .storage-panel h3 {
    margin: 0 0 var(--space-xs);
    color: var(--text-heading-card);
    font-size: var(--text-xl);
  }

  .storage-total {
    color: var(--text-on-dark);
    font-size: var(--text-sm);
    margin-bottom: var(--space-sm);
  }

  /* Native table chrome for the bespoke .files-table (browse surface, kept per
     §3.87). The admin storage table migrated to AspDataTable, which owns its own
     chrome, so the .storage-panel td/th overrides that lived here are gone. */
  table {
    width: 100%;
    border-collapse: collapse;
    margin-top: var(--space-lg);
  }

  th,
  td {
    border: 1px solid var(--border-subtle);
    padding: var(--space-xs);
    text-align: left;
  }

  th {
    background-color: var(--surface-elevated);
    color: var(--text-on-light);
  }

  td {
    color: var(--text-on-light);
  }

  /* Breadcrumbs */
  .breadcrumbs {
    width: 100%;
    text-align: left;
    padding: var(--space-sm) 0;
    margin-bottom: var(--space-sm);
    font-size: var(--text-sm);
    color: var(--text-on-light);
  }

  .breadcrumb-link {
    cursor: pointer;
    color: var(--brand-accent);
    text-decoration: underline;
  }

  .breadcrumb-link:hover {
    filter: brightness(1.2);
  }

  .breadcrumb-current {
    color: var(--text-on-light);
    text-decoration: none;
    cursor: default;
    font-weight: 600;
  }

  .breadcrumb-separator {
    color: var(--text-on-light);
    margin: 0 var(--space-2xs);
  }

  /* Tabs */
  .tabs {
    display: flex;
    gap: var(--space-sm);
    margin-bottom: var(--space-lg);
  }

  /* The members are AspSegmented's. The former .tab-btn rules are deleted
     rather than reduced — including .tab-btn.active, which painted the
     selected member in --brand-primary, the accent-budget spend §3.89 Q1
     built the primitive to stop. .tabs keeps its layout role only. */

  /* Upload section */
  .upload-section {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    margin-bottom: var(--space-lg);
    flex-wrap: wrap;
  }

  .file-input-hidden {
    display: none;
  }

  .selected-filename {
    color: var(--text-on-light);
    font-size: var(--text-sm);
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* New folder section */
  .new-folder-section {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    margin-bottom: var(--space-lg);
    flex-wrap: wrap;
  }

  /* Width only. The border, fill, ink and the placeholder treatment are
     AspInput's now — including the placeholder rule, which existed here
     because a bare <input> gets the browser's washed-out default and the DS
     control does not. */
  .folder-name-field {
    width: 200px;
  }


  /* Every button on this page is an AspButton now, the file trigger included
     (system_3 #11027), so the hand-made .btn / .btn-upload rules are gone. */

  /* Folder row styling */
  .folder-row {
    cursor: pointer;
  }

  .folder-row:hover td {
    background-color: var(--surface-elevated);
  }

  /* Feedback messages */
  .error-message {
    color: var(--feedback-error);
    margin-bottom: var(--space-md);
  }

  .success-message {
    color: var(--feedback-success);
    margin-bottom: var(--space-md);
  }

  /* One line a file; a 64-character sha256 wraps on a phone rather than
     widening the page. */
  .upload-outcomes {
    padding-left: var(--space-lg);
  }

  .sha256 {
    word-break: break-all;
  }

  .loading,
  .empty-state {
    color: var(--text-on-light);
    padding: var(--space-xl);
    font-size: var(--text-base);
  }

  /* File table overrides */
  .files-table {
    margin-top: 0;
  }

  .actions-cell {
    display: flex;
    gap: var(--space-xs);
  }

  /* Mobile */
  @media (max-width: 767px) {
    th,
    td {
      padding: var(--space-2xs);
      font-size: var(--text-sm);
    }

    .actions-cell {
      flex-direction: column;
    }

    .storage-panel {
      padding: var(--space-md);
    }

    .folder-name-field {
      width: 150px;
    }
  }
</style>
