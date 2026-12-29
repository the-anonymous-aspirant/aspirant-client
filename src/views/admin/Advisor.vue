<template>
  <div class="advisor-view page">
    <ApplicationHeader title="Advisor" back-to="/admin" back-label="Admin" />
    <h2 class="page-subtitle">Ask questions about your contracts, insurance, and legal documents</h2>

    <!-- The service not answering is one fact, said once, with one Try again, as
         on Voice Commander (UX walk AA-2, system_3 #12878; D1, S3, D2). A card
         whose read did not answer is not drawn, and every control that needs
         the service is held back with its reason. A 4xx is not "down": it
         keeps its card's own line. -->
    <div v-if="serviceUnreachable" class="status-banner degraded" role="alert" data-test="advisor-service-banner">
      <span class="status-dot degraded"></span>
      <span class="status-label">{{ serviceBannerMessage }}</span>
      <AspButton class="lone-retry" variant="secondary" size="sm" data-test="advisor-service-retry" :disabled="retrying" @click="retryAll">{{ retrying ? 'Trying again…' : 'Try again' }}</AspButton>
    </div>

    <!-- Source Registry -->
    <div v-if="!sourcesUnreachable || sourcesLoaded" class="sources-card" data-test="advisor-sources-card">
      <h3>Knowledge Base</h3>
      <p v-if="sourcesUnreachable" class="stale-line" data-test="advisor-sources-stale">Sources could not be refreshed.</p>
      <div v-if="sourcesLoading" class="loading-text">Loading sources...</div>
      <div v-else-if="sourcesError" class="read-failed" role="alert" data-test="advisor-sources-failed">
        <p class="error-text">{{ sourcesError }}</p>
        <AspButton class="lone-retry" variant="secondary" size="sm" data-test="advisor-sources-retry" @click="retrySources">Try again</AspButton>
      </div>
      <template v-else>
        <div class="sources-stats">
          <span>{{ sources.total_documents }} documents</span>
          <span class="stat-sep">|</span>
          <span>{{ sources.total_chunks }} chunks indexed</span>
        </div>
        <div class="domains-grid">
          <div
            v-for="domain in sources.domains"
            :key="domain.name"
            class="domain-wrapper"
          >
            <div
              class="domain-badge"
              :class="{ empty: !domain.has_content, active: domain.has_content, expanded: expandedDomain === domain.name }"
              :title="domain.description"
              @click="domain.has_content && toggleDomain(domain.name)"
              :style="{ cursor: domain.has_content ? 'pointer' : 'default' }"
            >
              <span class="domain-icon">{{ domainIcons[domain.icon] || '&#128196;' }}</span>
              <span class="domain-name">{{ domain.display_name }}</span>
              <span class="domain-count">{{ domain.document_count }}</span>
              <span v-if="domain.has_content" class="domain-chevron">{{ expandedDomain === domain.name ? '\u25B2' : '\u25BC' }}</span>
            </div>
            <div v-if="expandedDomain === domain.name && domain.documents" class="domain-docs-dropdown">
              <div v-for="doc in domain.documents" :key="doc.id" class="domain-doc-item">
                <span class="domain-doc-title">{{ doc.title }}</span>
                <span class="domain-doc-meta">{{ doc.doc_type }} &middot; {{ doc.chunk_count }} chunks</span>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- Chat Interface -->
    <div class="chat-card">
      <h3>Ask a Question</h3>

      <div class="chat-messages" ref="chatMessages">
        <div v-if="messages.length === 0" class="empty-chat">
          <p>Ask about your insurance coverage, employment benefits, rental rights, or anything else in your uploaded documents.</p>
        </div>
        <div
          v-for="(msg, idx) in messages"
          :key="idx"
          class="chat-message"
          :class="msg.role"
        >
          <div class="message-content">
            <div class="message-text" v-html="formatMessage(msg.text)"></div>
            <div v-if="msg.citations && msg.citations.length" class="citations">
              <div class="citations-header">Sources</div>
              <div
                v-for="(cite, ci) in msg.citations"
                :key="ci"
                class="citation"
              >
                <div class="cite-header">
                  <span class="cite-doc">{{ cite.document_title }}</span>
                  <span v-if="cite.section_title" class="cite-section">{{ cite.section_title }}</span>
                  <span v-if="cite.page_number" class="cite-page">p. {{ cite.page_number }}</span>
                </div>
                <div v-if="cite.text" class="cite-quote">{{ truncateQuote(cite.text) }}</div>
              </div>
            </div>
            <div v-if="msg.chunks_used !== undefined" class="message-meta">
              {{ msg.chunks_used }} chunks retrieved
            </div>
          </div>
        </div>
        <div v-if="querying" class="chat-message assistant">
          <div class="message-content">
            <div class="typing-indicator">
              <span></span><span></span><span></span>
            </div>
          </div>
        </div>
      </div>

      <div class="chat-input-area">
        <!-- A wrapper, not a class on the component, and the reason is
             AspTextarea's inheritAttrs: false — `class` travels in $attrs, and
             AspTextarea binds $attrs to the real <textarea> INSIDE its root, so
             a class passed here lands on a node this file's data-v attribute
             cannot reach. Measured: the field came out 190px in a 784px row.
             The wrapper carries flex: 1 and nothing else — the box is the DS's. -->
        <div class="chat-input">
          <AspTextarea
            v-model="question"
            placeholder="Ask a question..."
            :rows="2"
            :max-rows="6"
            :disabled="querying || serviceUnreachable"
            maxlength="2000"
            @keydown.enter.exact.prevent="askQuestion"
          />
        </div>
        <AspButton
          variant="primary"
          @click="askQuestion"
          :disabled="querying || serviceUnreachable || !question.trim()"
        >
          <span v-if="querying">Thinking...</span>
          <span v-else>Send</span>
        </AspButton>
      </div>
      <p v-if="serviceUnreachable" class="held-back" data-test="advisor-question-held-back">
        Questions are held back until the advisor responds.
      </p>
    </div>

    <!-- Document Management (Admin only) -->
    <div v-if="isAdmin" class="documents-card">
      <h3>Document Management</h3>

      <!-- Upload -->
      <div class="upload-section">
        <h4>Upload Document</h4>
        <div class="upload-form">
          <div class="form-row">
            <div class="form-group">
              <label>Domain</label>
              <AspSelect
                v-model="uploadDomain"
                searchable
                :options="domainOptions"
                placeholder="Select domain"
                aria-label="Domain"
                :disabled="uploading || serviceUnreachable"
              />
            </div>
            <div class="form-group">
              <label>Access Level</label>
              <AspSelect
                v-model="uploadAccess"
                :options="accessOptions"
                aria-label="Access Level"
                :disabled="uploading || serviceUnreachable"
              />
            </div>
          </div>
          <div class="form-group">
            <label for="advisor-files">Files (PDF, DOCX, TXT)</label>
            <!-- The browser's own file control painted in its own colours on
                 this card (UX walk AA3). The design system has no file input,
                 so a DS button opens a hidden native one, as on Assets. -->
            <div class="file-pick">
              <input
                id="advisor-files"
                type="file"
                ref="fileInput"
                class="file-input-hidden"
                accept=".pdf,.docx,.txt"
                :disabled="uploading || serviceUnreachable"
                multiple
                data-test="advisor-file-input"
                @change="onFilesSelected"
              />
              <AspButton variant="secondary" size="sm" :disabled="uploading || serviceUnreachable" data-test="advisor-choose-files" @click="$refs.fileInput.click()">Choose files</AspButton>
              <span class="file-pick__names" data-test="advisor-chosen-files">{{ chosenFilesLine }}</span>
            </div>
          </div>
          <AspButton
            class="btn-upload"
            variant="primary"
            @click="uploadDocuments"
            :disabled="uploading || serviceUnreachable || selectedFiles.length === 0 || !uploadDomain"
          >
            <span v-if="uploading">Uploading {{ uploadProgress }}...</span>
            <span v-else>Upload{{ selectedFiles.length > 1 ? ` (${selectedFiles.length} files)` : '' }}</span>
          </AspButton>
          <p v-if="serviceUnreachable" class="held-back" data-test="advisor-upload-held-back">
            Uploads are held back until the advisor responds.
          </p>
          <div v-if="uploadMessage" class="upload-message" :class="uploadMessageClass">
            {{ uploadMessage }}
          </div>
        </div>
      </div>

      <!-- Document List -->
      <div v-if="!docsUnreachable || docsLoaded" class="docs-list-section" data-test="advisor-docs-section">
        <h4>Uploaded Documents</h4>
        <p v-if="docsUnreachable" class="stale-line" data-test="advisor-docs-stale">Documents could not be refreshed.</p>
        <div v-if="docsLoading" class="loading-text">Loading...</div>
        <!-- A failed read is not an empty list (D2, UX walk AA3): before this,
             a 502 here showed "No documents uploaded yet." and logged the
             failure to the console, so the documents looked gone. -->
        <div v-else-if="docsError" class="read-failed" role="alert" data-test="advisor-docs-failed">
          <p class="error-text">{{ docsError }}</p>
          <AspButton class="lone-retry" variant="secondary" size="sm" data-test="advisor-docs-retry" @click="retryDocuments">Try again</AspButton>
        </div>
        <div v-else-if="documents.length === 0" class="empty-text" data-test="advisor-docs-empty">No documents uploaded yet.</div>
        <div v-else class="docs-table">
          <div v-for="doc in documents" :key="doc.id" class="doc-row">
            <div class="doc-info">
              <span class="doc-name">{{ doc.filename }}</span>
              <span class="doc-domain">{{ doc.domain }}</span>
              <span class="doc-access">{{ doc.access_level }}</span>
              <span class="doc-chunks">{{ doc.chunk_count }} chunks</span>
            </div>
            <div class="doc-actions">
              <AspButton variant="destructive" size="sm" @click="deleteDocument(doc.id)" :disabled="deleting === doc.id">
                {{ deleting === doc.id ? '...' : 'Delete' }}
              </AspButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
import axios from 'axios';
import { AspButton, AspSelect, AspTextarea } from '@aspirant/design-system';

// Not merely failed: the service did not answer at all (no response, or a
// 5xx). The same rule as Voice Commander's (system_3 #11006, #12878).
function isUnreachable(err) {
  return !err?.response || err.response.status >= 500;
}

export default {
  components: {
    ApplicationHeader,
    AspButton,
    AspSelect,
    AspTextarea,
  },
  data() {
    return {
      // Sources
      sources: null,
      sourcesLoading: true,
      sourcesError: null,
      sourcesUnreachable: false,
      sourcesLoaded: false,
      expandedDomain: null,

      // Chat
      messages: [],
      question: '',
      querying: false,

      // Documents
      documents: [],
      docsLoading: true,
      docsError: null,
      docsUnreachable: false,
      docsLoaded: false,
      // The banner's Try again while its re-reads are in flight (§3.188 Decision 1).
      retrying: false,
      uploading: false,
      uploadDomain: '',
      uploadAccess: 'admin',
      selectedFiles: [],
      uploadMessage: null,
      uploadMessageClass: '',
      uploadProgress: '',
      deleting: null,

      domainIcons: {
        shield: '\u{1F6E1}',
        briefcase: '\u{1F4BC}',
        home: '\u{1F3E0}',
        receipt: '\u{1F9FE}',
        scale: '\u{2696}',
        globe: '\u{1F30D}',
        'piggy-bank': '\u{1F4B0}',
        heart: '\u{2764}',
        file: '\u{1F4C4}',
      },
    };
  },
  computed: {
    isAdmin() {
      return localStorage.getItem('user_role') === 'Admin';
    },
    // Either read went unanswered: one banner, and everything that needs the
    // service held back (system_3 #12878).
    serviceUnreachable() {
      return this.sourcesUnreachable || this.docsUnreachable;
    },
    // The banner names the read that went unanswered, so leaving its card out
    // folds the failure into this line instead of hiding it (D2; design ack
    // c82105 on #12878). Both: the service as a whole.
    serviceBannerMessage() {
      if (this.sourcesUnreachable && this.docsUnreachable) return 'The advisor service is not responding.';
      const what = this.sourcesUnreachable ? 'Sources' : 'Documents';
      return `${what} could not be read — the advisor service is not responding.`;
    },
    domainList() {
      return this.sources?.domains || [];
    },
    // AspSelect takes `[{value,label}]` where the natives took <option> markup.
    // The domain select's old `<option value="" disabled>Select domain</option>`
    // becomes the `placeholder` prop rather than a disabled first entry: the
    // placeholder is exactly a non-selectable prompt shown while modelValue
    // matches no option, which is what that disabled option was standing in for.
    domainOptions() {
      return this.domainList.map(d => ({ value: d.name, label: d.display_name }));
    },
    chosenFilesLine() {
      const n = this.selectedFiles.length;
      if (n === 0) return 'No files chosen';
      return n === 1 ? this.selectedFiles[0].name : `${n} files: ${this.selectedFiles.map((f) => f.name).join(', ')}`;
    },
    accessOptions() {
      return [
        { value: 'admin', label: 'Admin only' },
        { value: 'family', label: 'Family' },
        { value: 'public', label: 'Public' },
      ];
    },
  },
  methods: {
    truncateQuote(text) {
      if (!text) return '';
      const max = 200;
      return text.length > max ? text.slice(0, max) + '...' : text;
    },

    toggleDomain(name) {
      this.expandedDomain = this.expandedDomain === name ? null : name;
    },

    async fetchSources() {
      try {
        const resp = await axios.get('/api/advisor/sources');
        this.sources = resp.data;
        this.sourcesError = null;
        this.sourcesUnreachable = false;
        this.sourcesLoaded = true;
      } catch (err) {
        this.sourcesUnreachable = isUnreachable(err);
        this.sourcesError = this.sourcesUnreachable
          ? null
          : 'Failed to load sources: ' + (err.response?.data?.detail || 'the advisor service did not answer');
      }
      this.sourcesLoading = false;
    },

    async fetchDocuments() {
      if (!this.isAdmin) return;
      try {
        const resp = await axios.get('/api/advisor/documents');
        const d = resp.data;
        this.documents = Array.isArray(d) ? d : d?.items || d?.documents || [];
        this.docsError = null;
        this.docsUnreachable = false;
        this.docsLoaded = true;
      } catch (err) {
        this.docsUnreachable = isUnreachable(err);
        // The sources card's own words for the same service (UX walk AA3).
        this.docsError = this.docsUnreachable
          ? null
          : 'Failed to load documents: ' + (err.response?.data?.detail || 'the advisor service did not answer');
      }
      this.docsLoading = false;
    },

    retrySources() {
      this.sourcesLoading = true;
      this.sourcesError = null;
      this.fetchSources();
    },

    retryDocuments() {
      this.docsLoading = true;
      this.docsError = null;
      this.fetchDocuments();
    },

    // The banner's one Try again: both reads get another try (#12878). It reads
    // "Trying again…" and is disabled until both have answered or failed, and
    // the banner keeps the name of a read that fails again (§3.188
    // Decision 1). The banner does not flicker away while they are in flight.
    async retryAll() {
      if (this.retrying) return;
      this.retrying = true;
      try {
        await Promise.all([this.fetchSources(), this.fetchDocuments()]);
      } finally {
        this.retrying = false;
      }
    },

    async askQuestion() {
      const q = this.question.trim();
      if (!q || this.querying || this.serviceUnreachable) return;

      this.messages.push({ role: 'user', text: q });
      this.question = '';
      this.querying = true;

      this.$nextTick(() => this.scrollToBottom());

      try {
        const role = localStorage.getItem('user_role') === 'Admin' ? 'admin' : 'family';
        const resp = await axios.post('/api/advisor/query', {
          question: q,
          role: role,
          top_k: 8,
        });
        this.messages.push({
          role: 'assistant',
          text: resp.data.answer,
          citations: resp.data.citations,
          chunks_used: resp.data.chunks_used,
        });
      } catch (err) {
        this.messages.push({
          role: 'assistant',
          text: 'Sorry, I encountered an error: ' + this.formatError(err),
        });
      }

      this.querying = false;
      this.$nextTick(() => this.scrollToBottom());
    },

    formatMessage(text) {
      // Simple markdown: bold, newlines
      return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>');
    },

    scrollToBottom() {
      const el = this.$refs.chatMessages;
      if (el) el.scrollTop = el.scrollHeight;
    },

    onFilesSelected(event) {
      this.selectedFiles = Array.from(event.target.files || []);
    },

    formatError(err) {
      const detail = err.response?.data?.detail;
      // The service's own detail when it sent one; page prose otherwise. This
      // used to return err.message, which is how "Request failed with status
      // code 502" reached the screen from every caller of this helper (#5304).
      if (!detail) return 'The advisor service did not answer. Try again.';
      if (typeof detail === 'string') return detail;
      if (Array.isArray(detail)) {
        return detail.map(d => d.msg || JSON.stringify(d)).join('; ');
      }
      return JSON.stringify(detail);
    },

    async uploadDocuments() {
      if (this.selectedFiles.length === 0 || !this.uploadDomain || this.serviceUnreachable) return;
      this.uploading = true;
      this.uploadMessage = null;

      const results = [];
      const errors = [];

      for (let i = 0; i < this.selectedFiles.length; i++) {
        const file = this.selectedFiles[i];
        this.uploadProgress = `(${i + 1}/${this.selectedFiles.length}) ${file.name}`;

        const formData = new FormData();
        formData.append('file', file);
        formData.append('domain', this.uploadDomain);
        formData.append('access_level', this.uploadAccess);

        try {
          const resp = await axios.post('/api/advisor/documents', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
            timeout: 120000,
          });
          results.push(`${resp.data.filename} (${resp.data.chunk_count} chunks)`);
        } catch (err) {
          errors.push(`${file.name}: ${this.formatError(err)}`);
        }
      }

      if (errors.length === 0) {
        this.uploadMessage = `Uploaded: ${results.join(', ')}`;
        this.uploadMessageClass = 'success';
      } else if (results.length > 0) {
        this.uploadMessage = `Uploaded: ${results.join(', ')}. Errors: ${errors.join('; ')}`;
        this.uploadMessageClass = 'error';
      } else {
        this.uploadMessage = `Upload failed: ${errors.join('; ')}`;
        this.uploadMessageClass = 'error';
      }

      this.selectedFiles = [];
      this.uploadProgress = '';
      if (this.$refs.fileInput) this.$refs.fileInput.value = '';
      await Promise.all([this.fetchSources(), this.fetchDocuments()]);
      this.uploading = false;
    },

    async deleteDocument(id) {
      if (!confirm('Delete this document and all its chunks?')) return;
      this.deleting = id;
      try {
        await axios.delete(`/api/advisor/documents/${id}`);
        await Promise.all([this.fetchSources(), this.fetchDocuments()]);
      } catch (err) {
        alert('Delete failed: ' + (err.response?.data?.detail || 'the advisor service did not answer'));
      }
      this.deleting = null;
    },
  },

  mounted() {
    this.fetchSources();
    this.fetchDocuments();
  },
};
</script>

<style scoped>
/* The shell's .app-main carries the one gutter and .page the one title y
   (system_3 #9192, #9501): no root padding, no 100vh box (it scrolled 64 px
   past the content), nothing centred at page level (§3.114). */
.advisor-view {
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
.empty-text,
.empty-chat {
  color: var(--text-muted);
  font-size: var(--text-sm);
  padding: var(--space-lg) 0;
  text-align: center;
}

/* Every error line here sits on a dark card. */
.error-text {
  color: var(--feedback-error-text-on-dark);
  font-size: var(--text-sm);
  margin: var(--space-sm) 0 0;
}

.read-failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-sm);
}

/* The service-down banner, the same shape as Voice Commander's and System
   Health's (system_3 #11006, #12878). */
.status-banner {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-xl);
  border-radius: var(--radius-lg);
  margin-bottom: var(--space-lg);
  font-weight: 600;
  flex-wrap: wrap;
}

.status-banner.degraded {
  background-color: var(--surface-elevated);
  background-image: linear-gradient(var(--feedback-warning-bg), var(--feedback-warning-bg));
  border: 2px solid var(--feedback-warning);
  color: var(--feedback-warning-text);
}

.status-label {
  /* A 12rem start, not `auto`: with `auto` the label starts as its whole
     sentence, which at 390 is wider than the row, so the wrap put the words
     on a new line and left the dot alone above them (system_3 #12884, UX
     walk AA-5). The words now wrap beside the dot; the button drops under
     them when the row is too narrow. */
  flex: 1 1 12rem;
  min-width: 0;
  /* The dot and the words share the first line's baseline, so the dot stays
     on the first line when the words wrap to two or three. */
  align-self: baseline;
}

.status-dot {
  flex-shrink: 0;
  align-self: baseline;
  width: 12px;
  height: 12px;
  border-radius: var(--radius-full);
  display: inline-block;
}

.status-dot.degraded {
  background-color: var(--feedback-warning-text);
}

/* Why a control is held back, under it, in the card's muted ink (as Voice
   Commander's Start Recording says it, #11006). */
.held-back,
.stale-line {
  color: var(--text-muted);
  font-size: var(--text-sm);
  margin: var(--space-sm) 0 0;
}

/* Sources Card */
/* Each dark card sets its own ink, so text that inherits it (the muted
   labels, the hint, the empty line, which mix from currentColor) reads on the
   card in both themes. The page root's on-light ink made them dark on dark in
   the light theme (UX walk AA3). */
.sources-card,
.chat-card,
.documents-card {
  color: var(--text-on-dark);
}

.sources-card {
  background-color: var(--surface-card);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.sources-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-sm) 0;
}

.sources-stats {
  font-size: var(--text-sm);
  color: var(--text-muted);
  margin-bottom: var(--space-md);
  display: flex;
  gap: var(--space-xs);
}

.stat-sep {
  color: var(--border-card);
}

.domains-grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.domain-badge {
  display: flex;
  align-items: center;
  gap: var(--space-2xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 500;
  transition: opacity var(--transition-fast);
}

.domain-badge.empty {
  background-color: var(--surface-card-inner);
  color: var(--text-muted);
  opacity: 0.5;
  border: 1px dashed var(--text-muted);
}

.domain-badge.active {
  background-color: var(--surface-card-inner);
  color: var(--text-on-dark);
  border: 1px solid var(--brand-primary);
}

.domain-icon {
  font-size: var(--text-sm);
}

.domain-count {
  background-color: rgba(255, 255, 255, 0.1);
  padding: 0 var(--space-2xs);
  border-radius: var(--radius-sm);
  font-size: 0.65rem;
}

.domain-chevron {
  font-size: 0.5rem;
  margin-left: var(--space-2xs);
  opacity: 0.6;
}

.domain-badge.expanded {
  border-color: var(--brand-accent);
}

.domain-wrapper {
  position: relative;
}

.domain-docs-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 10;
  margin-top: var(--space-2xs);
  background-color: var(--surface-card);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-md);
  padding: var(--space-xs);
  min-width: 250px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
}

.domain-doc-item {
  display: flex;
  flex-direction: column;
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
}

.domain-doc-item:hover {
  background-color: var(--surface-card-inner);
}

.domain-doc-title {
  font-size: var(--text-xs);
  color: var(--text-on-dark);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.domain-doc-meta {
  font-size: 0.65rem;
  color: var(--text-muted);
}

/* Chat Card */
.chat-card {
  background-color: var(--surface-card);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.chat-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

.chat-messages {
  max-height: 500px;
  overflow-y: auto;
  margin-bottom: var(--space-md);
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  scrollbar-width: thin;
  scrollbar-color: var(--brand-accent) var(--surface-card);
}

.chat-message {
  display: flex;
}

.chat-message.user {
  justify-content: flex-end;
}

.chat-message.user .message-content {
  background-color: var(--brand-primary);
  color: var(--text-on-fixed-light);
  border-radius: var(--radius-lg) var(--radius-lg) var(--radius-sm) var(--radius-lg);
  max-width: 80%;
}

.chat-message.assistant .message-content {
  background-color: var(--surface-card-inner);
  color: var(--text-on-dark);
  border-radius: var(--radius-lg) var(--radius-lg) var(--radius-lg) var(--radius-sm);
  max-width: 90%;
}

.message-content {
  padding: var(--space-sm) var(--space-md);
}

.message-text {
  font-size: var(--text-sm);
  line-height: 1.6;
  word-break: break-word;
}

.message-meta {
  font-size: var(--text-xs);
  color: var(--text-muted);
  margin-top: var(--space-xs);
  font-style: italic;
}

/* Citations */
.citations {
  margin-top: var(--space-sm);
  padding-top: var(--space-xs);
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}

.citations-header {
  font-size: var(--text-xs);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  margin-bottom: var(--space-2xs);
  font-weight: 600;
}

.citation {
  font-size: var(--text-xs);
  padding: var(--space-xs) var(--space-sm);
  margin-bottom: var(--space-xs);
  background-color: rgba(255, 255, 255, 0.03);
  border-left: 2px solid var(--brand-primary);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}

.cite-header {
  display: flex;
  gap: var(--space-xs);
  flex-wrap: wrap;
  margin-bottom: var(--space-2xs);
}

.cite-quote {
  font-style: italic;
  color: var(--text-muted);
  font-size: 0.7rem;
  line-height: 1.4;
  opacity: 0.8;
}

.cite-doc {
  color: var(--brand-primary);
  font-weight: 600;
}

.cite-section {
  color: var(--text-muted);
}

.cite-page {
  color: var(--text-muted);
  font-style: italic;
}

/* Typing indicator */
.typing-indicator {
  display: flex;
  gap: 4px;
  padding: var(--space-xs) 0;
}

.typing-indicator span {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background-color: var(--text-muted);
  animation: typing 1.4s infinite both;
}

.typing-indicator span:nth-child(2) { animation-delay: 0.2s; }
.typing-indicator span:nth-child(3) { animation-delay: 0.4s; }

@keyframes typing {
  0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; }
  40% { transform: scale(1); opacity: 1; }
}

/* Chat Input */
.chat-input-area {
  display: flex;
  gap: var(--space-sm);
  align-items: flex-end;
}

/* Was `.chat-input-area textarea`, hand-painting the box. AspTextarea paints
   it now (--surface-elevated fill, --text-body ink, --border-control at the
   WCAG 1.4.11 3:1 floor), and this file's scoped attribute cannot reach the
   real <textarea> inside it anyway. What is left is the one thing the DS
   cannot know: this control shares its row with a Send button and takes the
   remaining width. The near-white control on this dark card is §3.86, the same
   call GoalTreeCanvas's dialog records — an always-live data-entry control
   adopts the DS control fill rather than the card's inner fill. */
.chat-input {
  flex: 1;
  /* AspTextarea's own root is a block-level flex column, so it fills this. */
  min-width: 0;
}

/* .btn-send/.btn-upload/.btn-small/.btn-danger visuals now come from AspButton
   (primary / primary / destructive size="sm"); only .btn-upload's layout
   (align-self) is kept below. */

/* Documents Card */
.documents-card {
  background-color: var(--surface-card);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
}

.documents-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

.documents-card h4 {
  color: var(--text-on-dark);
  font-size: var(--text-base);
  margin: var(--space-lg) 0 var(--space-sm) 0;
}

/* Upload Form */
/* The rule between the upload form and the documents list belongs to the
   list, so a list left out while its read goes unanswered takes it along
   instead of leaving a line under nothing (#12878). */
.docs-list-section {
  margin-top: var(--space-lg);
  padding-top: var(--space-lg);
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}

.upload-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.form-row {
  display: flex;
  gap: var(--space-md);
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
  flex: 1;
}

.form-group label {
  font-size: var(--text-xs);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  font-weight: 600;
}

/* Both selects are AspSelect, which paints the §3.86 control box itself. The
   native file input is hidden behind a DS button (no DS component covers the
   type); the chosen names read beside it. */
.file-input-hidden {
  display: none;
}

.file-pick {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  flex-wrap: wrap;
  min-width: 0;
}

.file-pick__names {
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
  min-width: 0;
}

/* Layout only — visuals from AspButton (variant="primary"). */
.btn-upload {
  align-self: flex-start;
}

.upload-message {
  font-size: var(--text-sm);
}

.upload-message.success {
  color: var(--feedback-success);
}

.upload-message.error {
  color: var(--feedback-error-text-on-dark);
}

/* Document List */
.doc-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-sm);
  background-color: var(--surface-card-inner);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-xs);
}

.doc-info {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
}

.doc-name {
  color: var(--text-on-dark);
  font-weight: 600;
  font-size: var(--text-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 250px;
}

.doc-domain,
.doc-access,
.doc-chunks {
  font-size: var(--text-xs);
  padding: var(--space-2xs) var(--space-xs);
  border-radius: var(--radius-sm);
  background-color: rgba(255, 255, 255, 0.05);
  color: var(--text-muted);
}

/* Mobile */
@media (max-width: 768px) {

  .form-row {
    flex-direction: column;
  }

  .doc-info {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-2xs);
  }

  .chat-message.user .message-content,
  .chat-message.assistant .message-content {
    max-width: 95%;
  }
}
/* Below 640px a Try again is the one control of its banner or failed card, a
   labelled button alone in its slot, so it takes the 44px touch target at its
   natural width; unchanged from 640px up (§3.99 as amended by system_3 #14491;
   UX walk AA:1, system_3 #15183). Under its container's class, as on
   ReadState (#14329): AspButton's own `.btn--size-sm` 24px minimum has a
   class's weight too, and loads later. */
@media (max-width: 639.98px) {
  .status-banner .lone-retry,
  .read-failed .lone-retry {
    min-height: 44px;
  }
}
</style>
