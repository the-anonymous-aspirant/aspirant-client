<template>
  <div class="voice-commander page">
    <ApplicationHeader title="Voice Commander" back-to="/admin" back-label="Admin" />
    <h2 class="page-subtitle">Record voice commands and manage extracted tasks</h2>

    <!-- One line, in words, before any per-card detail: the service not
         answering is one fact, not four separate raw errors (D2, D4, S3;
         §3.144 Decision 5; system_3 #11006, UX walk AA4). Mirrors the
         SystemHealth.vue status-banner shape from the same UX walk (#11003). -->
    <div v-if="serviceUnreachable" class="status-banner degraded" role="alert" data-test="service-banner">
      <span class="status-dot degraded"></span>
      <span class="status-label">{{ serviceBannerMessage }}</span>
      <AspButton class="lone-retry" variant="secondary" size="sm" data-test="service-banner-retry" :disabled="retrying" @click="retryAll">{{ retrying ? 'Trying again…' : 'Try again' }}</AspButton>
    </div>

    <!-- Record Card -->
    <div class="record-card">
      <h3>Record</h3>
      <div class="record-controls">
        <AspButton
          class="btn-record"
          :disabled="recordState === 'uploading' || (recordState === 'idle' && messagesUnreachable)"
          :variant="recordState === 'recording' ? 'destructive' : 'primary'"
          @click="toggleRecording"
        >
          <span v-if="recordState === 'idle'">Start Recording</span>
          <span v-else-if="recordState === 'recording'">Stop & Send</span>
          <span v-else-if="recordState === 'uploading'">Uploading...</span>
        </AspButton>
        <AspButton
          v-if="recordState === 'recording'"
          class="btn-cancel-record"
          variant="secondary"
          @click="cancelRecording"
        >Cancel</AspButton>
        <span v-if="recordState === 'recording'" class="recording-indicator">
          <span class="pulse-dot"></span>
          {{ recordingDuration }}s
        </span>
        <span v-if="recordError" class="error-text">{{ recordError }}</span>
      </div>
      <!-- Says where a recording goes, or that it is held back, instead of
           staying silently offered into a dead service (system_3 #11006). -->
      <p class="record-destination">
        <template v-if="messagesUnreachable">Recording is held back until the voice commander responds.</template>
        <template v-else>Recordings go to the voice commander for transcription.</template>
      </p>
    </div>

    <!-- A card whose read did not answer is not drawn: the banner above
         already names it, so a "Not loaded" placeholder only repeated that
         sentence and kept the card's controls on offer (UX walk AA-2,
         system_3 #12878; D1, S3, D2). -->

    <!-- Recent Messages Card -->
    <div v-if="!messagesUnreachable || messagesLoaded" class="messages-card" data-test="messages-card">
      <div class="card-header-row">
        <h3>Recent Messages</h3>
        <!-- Names what it processes, and leaves the Filters card, where on a
             phone it read as an apply button (system_3 #11006). -->
        <AspButton
          class="btn-process"
          variant="primary"
          size="sm"
          data-test="process-transcriptions"
          @click="processNow"
          :disabled="processing || processHeld"
        >
          <span v-if="processing">Processing...</span>
          <span v-else>Process Transcriptions</span>
        </AspButton>
      </div>
      <!-- Processing posts /api/commander/process and reports on the Tasks
           card, so while the messages or tasks read goes unanswered the
           button is held back with its reason, as Start Recording is
           (system_3 #12878). -->
      <p v-if="processHeld" class="held-back" data-test="process-held-back">
        Processing is held back until the voice commander responds.
      </p>
      <p v-if="messagesUnreachable" class="stale-line" data-test="messages-stale">Messages could not be refreshed.</p>
      <div v-if="messagesLoading && messages.length === 0" class="loading-text">Loading messages...</div>
      <div v-else-if="messagesError" class="error-text">{{ messagesError }}</div>
      <div v-else-if="messages.length === 0" class="empty-text">No voice messages yet.</div>
      <AspDataTable v-else class="messages-table" :columns="messageColumns" :rows="recentMessages" row-key="id">
        <template #cell-date="{ row }">{{ formatDate(row.created_at) }}</template>
        <template #cell-time="{ row }">{{ formatTime(row.created_at) }}</template>
        <template #cell-status="{ row }">
          <span class="status-badge" :class="row.status">{{ row.status }}</span>
        </template>
        <template #cell-transcription="{ row }">
          <span class="transcription-cell">{{ row.transcription || '—' }}</span>
        </template>
        <template #cell-actions="{ row }">
          <AspTooltip content="Delete">
            <AspButton variant="ghost" size="icon" aria-label="Delete" @click="deleteMessage(row.id)">
              &times;
            </AspButton>
          </AspTooltip>
        </template>
      </AspDataTable>
    </div>

    <!-- Filter Bar: it filters the Tasks card, so it is drawn only with it. -->
    <div v-if="!tasksUnreachable || tasksLoaded" class="filter-card" data-test="filter-card">
      <h3>Filters</h3>
      <div class="filter-controls">
        <!-- The two captions here are <span>s, not <label for>s, and that is a
             constraint AspSelect imposes rather than a preference. It leaves
             inheritAttrs on and binds nothing to its trigger, so an `id` passed
             from here lands on its wrapper <div> — a <label for> pointing at it
             would reference a non-labelable element and associate with nothing.
             The accessible name therefore rides `aria-label`, and the visible
             caption is a span sharing the row's caption rule so all three
             captions still read alike (the mixed-caption regression #4296
             forbids). AspInput below keeps its real <label for>, because
             AspInput does set inheritAttrs false and puts `id` on the real
             <input>. -->
        <div class="filter-group">
          <span class="filter-caption">Status</span>
          <AspSelect
            :model-value="statusFilter"
            :options="statusOptions"
            aria-label="Status"
            @update:model-value="v => { statusFilter = v; resetAndFetch() }"
          />
        </div>
        <div class="filter-group">
          <span class="filter-caption">Priority</span>
          <AspSelect
            :model-value="priorityFilter"
            :options="priorityOptions"
            aria-label="Priority"
            @update:model-value="v => { priorityFilter = v; resetAndFetch() }"
          />
        </div>
        <div class="filter-group">
          <label for="label-filter">Label</label>
          <!-- Kept as `text` rather than `search`: the `search` type renders a
               leading magnifier, which reads as a second caption under a control
               the row already captions "LABEL". The glyph earns its place only
               where a field carries no caption and a "Search..." placeholder, so
               it is the affordance rather than a duplicate here. -->
          <AspInput
            id="label-filter"
            v-model="labelFilter"
            type="text"
            placeholder="Filter by label..."
            @input="debouncedFetch"
          />
        </div>
      </div>
    </div>

    <!-- Tasks Table -->
    <div v-if="!tasksUnreachable || tasksLoaded" class="tasks-card" data-test="tasks-card">
      <h3>Tasks</h3>
      <p v-if="tasksUnreachable" class="stale-line" data-test="tasks-stale">Tasks could not be refreshed.</p>
      <div v-if="tasksLoading && tasks.length === 0" class="loading-text">Loading tasks...</div>
      <div v-else-if="tasksError" class="error-text">{{ tasksError }}</div>
      <div v-else-if="tasks.length === 0" class="empty-text">No commander tasks yet.</div>
      <table v-else class="tasks-table">
        <thead>
          <tr>
            <th class="id-col">#</th>
            <th>Title</th>
            <th>Status</th>
            <th>Priority</th>
            <th>Label</th>
            <th>Due Date</th>
            <th>Created</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <template v-for="(task, index) in tasks" :key="task.id">
            <tr class="task-row" :class="{ expanded: expandedTaskId === task.id }" @click="toggleExpand(task.id)">
              <td class="id-cell">{{ taskVoiceId(index) }}</td>
              <td class="title-cell">{{ task.title }}</td>
              <td class="status-cell">
                <span class="status-badge" :class="task.status">{{ formatStatus(task.status) }}</span>
              </td>
              <!-- .cell-label names the field in the narrow card (system_3 #13104),
                   where the header row is not drawn; an empty field is left out. -->
              <td class="secondary-cell">
                <span class="cell-label">Priority</span>
                <span class="cell-value">
                  <AspBadge v-if="isLoudPriority(task.priority)" variant="chip" size="sm" data-test="priority" :data-priority="task.priority">{{ task.priority }}</AspBadge>
                  <span v-else class="priority-word" :class="{ 'priority-word--low': task.priority === 'low' }" data-test="priority" :data-priority="task.priority">{{ task.priority }}</span>
                </span>
              </td>
              <td class="secondary-cell" :class="{ 'is-empty': !task.label }">
                <span class="cell-label">Label</span>
                <span class="cell-value">{{ task.label || '—' }}</span>
              </td>
              <td class="secondary-cell" :class="{ 'is-empty': !task.due_date }">
                <span class="cell-label">Due</span>
                <span class="cell-value">{{ formatDate(task.due_date) }}</span>
              </td>
              <td class="secondary-cell">
                <span class="cell-label">Created</span>
                <span class="cell-value">{{ formatDate(task.created_at) }}</span>
              </td>
              <td class="actions-cell" @click.stop>
                <AspTooltip v-if="task.status !== 'closed'" content="Close task">
                  <AspButton
                    variant="ghost"
                    size="icon"
                    aria-label="Close task"
                    @click="closeTask(task.id)"
                  >
                    &#10003;
                  </AspButton>
                </AspTooltip>
                <AspTooltip v-if="task.status === 'closed'" content="Reopen task">
                  <AspButton
                    variant="ghost"
                    size="icon"
                    aria-label="Reopen task"
                    @click="reopenTask(task.id)"
                  >
                    &#8634;
                  </AspButton>
                </AspTooltip>
                <AspTooltip content="Delete">
                  <AspButton variant="ghost" size="icon" aria-label="Delete" @click="deleteTask(task.id)">
                    &times;
                  </AspButton>
                </AspTooltip>
              </td>
            </tr>
            <tr v-if="expandedTaskId === task.id" class="detail-row">
              <td colspan="8">
                <div class="task-detail">
                  <div class="detail-field" v-if="task.description">
                    <strong>Description</strong>
                    <p>{{ task.description }}</p>
                  </div>
                  <div class="detail-field" v-if="task.voice_message_id">
                    <strong>Voice Message Reference</strong>
                    <p>{{ task.voice_message_id }}</p>
                  </div>
                  <div class="detail-timestamps">
                    <div class="detail-field">
                      <strong>Created</strong>
                      <p>{{ formatDateTime(task.created_at) }}</p>
                    </div>
                    <div class="detail-field" v-if="task.updated_at">
                      <strong>Updated</strong>
                      <p>{{ formatDateTime(task.updated_at) }}</p>
                    </div>
                    <div class="detail-field" v-if="task.closed_at">
                      <strong>Closed</strong>
                      <p>{{ formatDateTime(task.closed_at) }}</p>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>

      <!-- Pagination -->
      <div v-if="totalPages > 1" class="pagination">
        <AspButton variant="secondary" size="sm" :disabled="page <= 1" @click="goToPage(page - 1)">&laquo; Prev</AspButton>
        <span class="page-info">Page {{ page }} of {{ totalPages }}</span>
        <AspButton variant="secondary" size="sm" :disabled="page >= totalPages" @click="goToPage(page + 1)">Next &raquo;</AspButton>
      </div>
    </div>

    <!-- Notes Card -->
    <div v-if="!notesUnreachable || notesLoaded" class="notes-card" data-test="notes-card">
      <h3>Notes</h3>
      <p v-if="notesUnreachable" class="stale-line" data-test="notes-stale">Notes could not be refreshed.</p>
      <div v-if="notesLoading && notes.length === 0" class="loading-text">Loading notes...</div>
      <div v-else-if="notesError" class="error-text">{{ notesError }}</div>
      <div v-else-if="notes.length === 0" class="empty-text">No diary notes yet.</div>
      <div v-else class="notes-list">
        <div v-for="note in notes" :key="note.id" class="note-entry" @click="toggleNoteExpand(note.id)">
          <div class="note-header">
            <div class="note-meta">
              <span class="note-date">{{ formatDateTime(note.created_at) }}</span>
              <span v-if="note.mood" class="mood-badge" :class="note.mood">{{ note.mood }}</span>
              <span v-if="note.tag" class="tag-badge">{{ note.tag }}</span>
            </div>
            <AspTooltip content="Delete">
              <AspButton variant="ghost" size="icon" aria-label="Delete" @click.stop="deleteNote(note.id)">
                &times;
              </AspButton>
            </AspTooltip>
          </div>
          <div class="note-title" v-if="note.title">{{ note.title }}</div>
          <div class="note-content" :class="{ expanded: expandedNoteId === note.id }">
            {{ note.content }}
          </div>
          <div v-if="note.noted_at" class="note-noted-at">
            Noted for: {{ formatDate(note.noted_at) }}
          </div>
        </div>
      </div>

      <!-- Notes Pagination -->
      <div v-if="notesTotalPages > 1" class="pagination">
        <AspButton variant="secondary" size="sm" :disabled="notesPage <= 1" @click="goToNotesPage(notesPage - 1)">&laquo; Prev</AspButton>
        <span class="page-info">Page {{ notesPage }} of {{ notesTotalPages }}</span>
        <AspButton variant="secondary" size="sm" :disabled="notesPage >= notesTotalPages" @click="goToNotesPage(notesPage + 1)">Next &raquo;</AspButton>
      </div>
    </div>

    <!-- Vocabulary Reference -->
    <div v-if="!vocabularyUnreachable || vocabularyLoaded" class="vocabulary-card" data-test="vocabulary-card">
      <h3>Command Vocabulary Reference</h3>
      <p v-if="vocabularyUnreachable" class="stale-line" data-test="vocabulary-stale">The vocabulary could not be refreshed.</p>
      <div v-if="vocabularyLoading" class="loading-text">Loading vocabulary...</div>
      <div v-else-if="vocabularyError" class="error-text">{{ vocabularyError }}</div>
      <div v-else-if="!vocabulary" class="empty-text">No vocabulary data available.</div>
      <div v-else class="vocabulary-content">

        <!-- Grammar -->
        <div class="vocab-section" v-if="vocabulary.grammar">
          <div class="vocab-section-header">Grammar</div>
          <p class="vocab-description">Commands follow a flat CRUD pattern. No end delimiter needed — commands end at the next COMMAND keyword or end of input.</p>
          <code class="vocab-syntax">{{ vocabulary.grammar }}</code>
        </div>

        <!-- Operations -->
        <div class="vocab-section" v-if="vocabulary.operations">
          <div class="vocab-section-header">Operations</div>
          <div class="vocab-badges">
            <span v-for="op in vocabulary.operations" :key="op" class="status-badge open">{{ op }}</span>
          </div>
        </div>

        <!-- Tables & Dimensions -->
        <div class="vocab-section" v-if="vocabulary.tables">
          <div class="vocab-section-header">Tables & Dimensions</div>
          <div v-for="(info, tableName) in vocabulary.tables" :key="tableName" class="vocab-table-group">
            <div class="vocab-table-name">{{ tableName }}</div>
            <p class="vocab-description" v-if="info.notes">{{ info.notes }}</p>
            <div class="vocab-badges" v-if="info.dimensions">
              <span v-for="dim in info.dimensions" :key="dim" class="tag-badge">{{ dim }}</span>
            </div>
          </div>
        </div>

        <!-- Priorities -->
        <div class="vocab-section" v-if="vocabulary.priorities">
          <div class="vocab-section-header">Priorities</div>
          <div class="vocab-badges">
            <template v-for="p in vocabulary.priorities" :key="p">
              <AspBadge v-if="isLoudPriority(p)" variant="chip" size="sm" data-test="priority" :data-priority="p">{{ p }}</AspBadge>
              <span v-else class="priority-word" :class="{ 'priority-word--low': p === 'low' }" data-test="priority" :data-priority="p">{{ p }}</span>
            </template>
          </div>
        </div>

        <!-- Examples -->
        <div class="vocab-section" v-if="vocabulary.examples && vocabulary.examples.length">
          <div class="vocab-section-header">Examples</div>
          <div class="vocab-examples">
            <code v-for="(ex, i) in vocabulary.examples" :key="i" class="vocab-example">{{ ex }}</code>
          </div>
        </div>

      </div>
    </div>
  </div>
</template>

<script>
import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
import { AspInput, AspButton, AspSelect, AspTooltip, AspDataTable, AspBadge } from '@aspirant/design-system';
import axios from 'axios';

// The API's own error is `{code, message}` (the structured shape used across
// this codebase, e.g. `no-transport-strings.spec.ts`'s
// `err.response?.data?.error?.message` convention) — never a bare string, so
// joining `err.response?.data?.error` straight into a sentence renders
// "[object Object]". This reads the API's own words and never the object or
// axios's own `err.message` (system_3 #11006, UX walk AA4).
function apiErrorMessage(err, fallback) {
  const msg = err?.response?.data?.error?.message;
  return typeof msg === 'string' && msg ? msg : fallback;
}

// "The service does not answer": no response came back at all, or the
// gateway/service itself answered with a 5xx. A 4xx is the server answering,
// just not with what was asked for, and keeps its own specific wording.
function isUnreachable(err) {
  return !err?.response || err.response.status >= 500;
}

const joinNames = (names) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export default {
  components: { ApplicationHeader, AspInput, AspButton, AspSelect, AspTooltip, AspDataTable, AspBadge },
  data() {
    return {
      // #4278-A2: the recent-messages table is a uniform read, so it rides the
      // DS AspDataTable. Date/Time/Status/Transcription/actions render through
      // cell slots; no column sorts (the list is already newest-first).
      messageColumns: [
        { key: 'date', label: 'Date', sortable: false },
        { key: 'time', label: 'Time', sortable: false },
        { key: 'status', label: 'Status', sortable: false },
        { key: 'transcription', label: 'Transcription', sortable: false },
        { key: 'actions', label: '', sortable: false },
      ],

      // Recording state
      recordState: 'idle', // idle | recording | uploading
      recordError: null,
      recordingDuration: 0,
      mediaRecorder: null,
      audioChunks: [],
      durationTimer: null,

      // Messages state
      messages: [],
      messagesLoading: true,
      messagesError: null,
      // True when the messages read did not merely fail, but the service did
      // not answer at all (no response, or a 5xx). Drives the top banner
      // (system_3 #11006, UX walk AA4) and hides the card (#12878).
      messagesUnreachable: false,
      messagesLoaded: false,
      recentMessageLimit: 5,

      // Tasks state
      tasks: [],
      tasksLoading: true,
      tasksError: null,
      tasksUnreachable: false,
      tasksLoaded: false,
      processing: false,
      statusFilter: '',
      priorityFilter: '',
      labelFilter: '',
      page: 1,
      pageSize: 20,
      totalTasks: 0,
      totalPages: 1,
      expandedTaskId: null,

      // Notes state
      notes: [],
      notesLoading: true,
      notesError: null,
      notesUnreachable: false,
      notesLoaded: false,
      notesPage: 1,
      notesPageSize: 20,
      notesTotalPages: 1,
      expandedNoteId: null,

      // Vocabulary state
      vocabulary: null,
      vocabularyLoading: true,
      vocabularyError: null,
      vocabularyUnreachable: false,
      vocabularyLoaded: false,
      // The banner's Try again while its re-reads are in flight (§3.188 Decision 1).
      retrying: false,

      // Timers
      messagesRefreshTimer: null,
      tasksRefreshTimer: null,
      notesRefreshTimer: null,
      debounceTimer: null,
    };
  },
  computed: {
    recentMessages() {
      return this.messages.slice(0, this.recentMessageLimit);
    },
    // AspSelect takes `[{value,label}]` where the natives took <option> markup.
    // '' stays a real option, not the `placeholder` prop: it is the value the
    // filters refetch on, and a placeholder is not selectable.
    statusOptions() {
      return [
        { value: '', label: 'All' },
        { value: 'open', label: 'Open' },
        { value: 'in_progress', label: 'In Progress' },
        { value: 'closed', label: 'Closed' },
      ];
    },
    priorityOptions() {
      return [
        { value: '', label: 'All' },
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'critical', label: 'Critical' },
      ];
    },
    // Which of the four reads did not answer at all, named so the one top
    // line can say what it covers rather than "something failed" (D2, D4;
    // mirrors SystemHealth.vue's partialBanner, same UX walk, #11003).
    unreachableSections() {
      const sections = [];
      if (this.messagesUnreachable) sections.push('messages');
      if (this.tasksUnreachable) sections.push('tasks');
      if (this.notesUnreachable) sections.push('notes');
      if (this.vocabularyUnreachable) sections.push('vocabulary');
      return sections;
    },
    serviceUnreachable() {
      return this.unreachableSections.length > 0;
    },
    // Processing posts /api/commander/process and reports on the Tasks card,
    // so it waits on those two reads, not on notes or the vocabulary (design
    // c82133 on #12878).
    processHeld() {
      return this.messagesUnreachable || this.tasksUnreachable;
    },
    serviceBannerMessage() {
      if (this.unreachableSections.length === 4) {
        return 'The voice commander service is not responding.';
      }
      const list = joinNames(this.unreachableSections);
      return `${list.charAt(0).toUpperCase()}${list.slice(1)} could not be read — the voice commander service is not responding.`;
    },
  },
  methods: {
    // The loud end of the ordered priority scale gets a chip; the rest is a
    // plain word (system_3 #13254, design_conventions §3.191).
    isLoudPriority(priority) {
      return priority === 'high' || priority === 'critical';
    },
    // --- Recording methods ---

    async toggleRecording() {
      if (this.recordState === 'recording') {
        this.stopRecording();
      } else {
        await this.startRecording();
      }
    },

    async startRecording() {
      this.recordError = null;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
        this.audioChunks = [];

        this.mediaRecorder.ondataavailable = (e) => {
          if (e.data.size > 0) this.audioChunks.push(e.data);
        };

        this.mediaRecorder.onstop = () => {
          // Stop all tracks to release the microphone
          stream.getTracks().forEach(t => t.stop());
          this.uploadRecording();
        };

        this.mediaRecorder.start();
        this.recordState = 'recording';
        this.recordingDuration = 0;
        this.durationTimer = setInterval(() => {
          this.recordingDuration++;
        }, 1000);
      } catch (err) {
        this.recordError = 'Microphone access denied or unavailable.';
      }
    },

    stopRecording() {
      clearInterval(this.durationTimer);
      if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
        this.mediaRecorder.stop();
      }
    },

    cancelRecording() {
      clearInterval(this.durationTimer);
      if (this.mediaRecorder) {
        // Remove the onstop handler so it doesn't upload
        this.mediaRecorder.onstop = () => {
          this.mediaRecorder.stream.getTracks().forEach(t => t.stop());
        };
        if (this.mediaRecorder.state === 'recording') {
          this.mediaRecorder.stop();
        }
      }
      this.audioChunks = [];
      this.recordState = 'idle';
      this.recordingDuration = 0;
    },

    async uploadRecording() {
      this.recordState = 'uploading';
      try {
        const blob = new Blob(this.audioChunks, { type: 'audio/webm' });
        const formData = new FormData();
        formData.append('file', blob, 'recording.webm');

        await axios.post('/api/voice-messages', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });

        await this.fetchMessages();
      } catch (err) {
        this.recordError = 'Upload failed: ' + apiErrorMessage(err, 'The recording could not be uploaded. Try again.');
      }
      this.recordState = 'idle';
    },

    // --- Messages methods ---

    async fetchMessages() {
      try {
        const resp = await axios.get('/api/voice-messages');
        this.messages = resp.data.items || [];
        this.messagesError = null;
        this.messagesUnreachable = false;
        this.messagesLoaded = true;
      } catch (err) {
        if (isUnreachable(err)) {
          this.messagesUnreachable = true;
          if (!this.messagesLoaded) this.messagesError = null;
        } else {
          this.messagesUnreachable = false;
          if (this.messages.length === 0) this.messagesError = 'Failed to load messages: ' + apiErrorMessage(err, 'The voice messages could not be loaded.');
        }
      }
      this.messagesLoading = false;
    },

    async deleteMessage(id) {
      try {
        await axios.delete(`/api/voice-messages/${id}`);
        this.messages = this.messages.filter(m => m.id !== id);
      } catch (err) {
        this.messagesError = 'Delete failed: ' + apiErrorMessage(err, 'That could not be deleted. Try again.');
      }
    },

    startMessagesAutoRefresh() {
      this.messagesRefreshTimer = setInterval(() => {
        const hasPending = this.messages.some(
          m => m.status === 'pending' || m.status === 'processing'
        );
        if (hasPending) {
          this.fetchMessages();
        }
      }, 10000);
    },

    // --- Tasks methods ---

    async fetchTasks() {
      try {
        const params = new URLSearchParams();
        if (this.statusFilter) params.append('status', this.statusFilter);
        if (this.priorityFilter) params.append('priority', this.priorityFilter);
        if (this.labelFilter) params.append('label', this.labelFilter);
        params.append('page', this.page);
        params.append('page_size', this.pageSize);

        const resp = await axios.get(`/api/commander/tasks?${params}`);
        this.tasks = resp.data.items || [];
        this.totalTasks = resp.data.total || 0;
        this.totalPages = Math.ceil(this.totalTasks / this.pageSize) || 1;
        this.tasksError = null;
        this.tasksUnreachable = false;
        this.tasksLoaded = true;
      } catch (err) {
        if (isUnreachable(err)) {
          this.tasksUnreachable = true;
          if (!this.tasksLoaded) this.tasksError = null;
        } else {
          this.tasksUnreachable = false;
          if (this.tasks.length === 0) this.tasksError = 'Failed to load tasks: ' + apiErrorMessage(err, 'The tasks could not be loaded.');
        }
      }
      this.tasksLoading = false;
    },

    async processNow() {
      this.processing = true;
      try {
        await axios.post('/api/commander/process');
        await this.fetchTasks();
      } catch (err) {
        this.tasksError = 'Process failed: ' + apiErrorMessage(err, 'The process could not be started. Try again.');
      }
      this.processing = false;
    },

    async closeTask(id) {
      try {
        await axios.patch(`/api/commander/tasks/${id}`, { status: 'closed' });
        await this.fetchTasks();
      } catch (err) {
        this.tasksError = 'Close failed: ' + apiErrorMessage(err, 'The task could not be closed. Try again.');
      }
    },

    async reopenTask(id) {
      try {
        await axios.patch(`/api/commander/tasks/${id}`, { status: 'open' });
        await this.fetchTasks();
      } catch (err) {
        this.tasksError = 'Reopen failed: ' + apiErrorMessage(err, 'The task could not be reopened. Try again.');
      }
    },

    async deleteTask(id) {
      try {
        await axios.delete(`/api/commander/tasks/${id}`);
        this.tasks = this.tasks.filter(t => t.id !== id);
      } catch (err) {
        this.tasksError = 'Delete failed: ' + apiErrorMessage(err, 'That could not be deleted. Try again.');
      }
    },

    resetAndFetch() {
      this.page = 1;
      this.fetchTasks();
    },

    debouncedFetch() {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.page = 1;
        this.fetchTasks();
      }, 300);
    },

    goToPage(p) {
      this.page = p;
      this.fetchTasks();
    },

    taskVoiceId(index) {
      // Tasks display newest-first, but voice IDs are 1-based oldest-first
      return this.totalTasks - ((this.page - 1) * this.pageSize + index);
    },

    toggleExpand(id) {
      this.expandedTaskId = this.expandedTaskId === id ? null : id;
    },

    startTasksAutoRefresh() {
      this.tasksRefreshTimer = setInterval(() => {
        this.fetchTasks();
      }, 15000);
    },

    // --- Notes methods ---

    async fetchNotes() {
      try {
        const params = new URLSearchParams();
        params.append('page', this.notesPage);
        params.append('page_size', this.notesPageSize);

        const resp = await axios.get(`/api/commander/notes?${params}`);
        this.notes = resp.data.items || [];
        this.notesTotalPages = resp.data.total_pages || 1;
        this.notesError = null;
        this.notesUnreachable = false;
        this.notesLoaded = true;
      } catch (err) {
        if (isUnreachable(err)) {
          this.notesUnreachable = true;
          if (!this.notesLoaded) this.notesError = null;
        } else {
          this.notesUnreachable = false;
          if (this.notes.length === 0) this.notesError = 'Failed to load notes: ' + apiErrorMessage(err, 'The notes could not be loaded.');
        }
      }
      this.notesLoading = false;
    },

    async deleteNote(id) {
      try {
        await axios.delete(`/api/commander/notes/${id}`);
        this.notes = this.notes.filter(n => n.id !== id);
      } catch (err) {
        this.notesError = 'Delete failed: ' + apiErrorMessage(err, 'That could not be deleted. Try again.');
      }
    },

    toggleNoteExpand(id) {
      this.expandedNoteId = this.expandedNoteId === id ? null : id;
    },

    goToNotesPage(p) {
      this.notesPage = p;
      this.fetchNotes();
    },

    startNotesAutoRefresh() {
      this.notesRefreshTimer = setInterval(() => {
        this.fetchNotes();
      }, 15000);
    },

    // --- Vocabulary methods ---

    async fetchVocabulary() {
      try {
        const resp = await axios.get('/api/commander/vocabulary');
        this.vocabulary = resp.data;
        this.vocabularyError = null;
        this.vocabularyUnreachable = false;
        this.vocabularyLoaded = true;
      } catch (err) {
        if (isUnreachable(err)) {
          this.vocabularyUnreachable = true;
          this.vocabularyError = null;
        } else {
          this.vocabularyUnreachable = false;
          this.vocabularyError = 'Failed to load vocabulary: ' + apiErrorMessage(err, 'The vocabulary could not be loaded.');
        }
      }
      this.vocabularyLoading = false;
    },

    // The top banner's one Try again: every read that can be stuck gets another
    // try (system_3 #11006, UX walk AA4). It reads "Trying again…" and is
    // disabled until all four have answered or failed; the banner keeps the
    // name of any read that fails again (§3.188 Decision 1, #12878).
    async retryAll() {
      if (this.retrying) return;
      this.retrying = true;
      try {
        await Promise.all([this.fetchMessages(), this.fetchTasks(), this.fetchNotes(), this.fetchVocabulary()]);
      } finally {
        this.retrying = false;
      }
    },

    // --- Formatting helpers ---

    formatDate(ts) {
      if (!ts) return '—';
      return new Date(ts).toLocaleDateString();
    },

    formatTime(ts) {
      if (!ts) return '—';
      return new Date(ts).toLocaleTimeString();
    },

    formatDateTime(ts) {
      if (!ts) return '—';
      const d = new Date(ts);
      return d.toLocaleDateString() + ' ' + d.toLocaleTimeString();
    },

    formatStatus(status) {
      if (!status) return '—';
      return status.replace(/_/g, ' ');
    },

    formatVocabCategory(category) {
      if (!category) return '';
      return category.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    },
  },

  mounted() {
    this.fetchMessages();
    this.fetchTasks();
    this.fetchNotes();
    this.fetchVocabulary();
    this.startMessagesAutoRefresh();
    this.startTasksAutoRefresh();
    this.startNotesAutoRefresh();
  },

  beforeUnmount() {
    clearInterval(this.messagesRefreshTimer);
    clearInterval(this.tasksRefreshTimer);
    clearInterval(this.notesRefreshTimer);
    clearInterval(this.durationTimer);
    clearTimeout(this.debounceTimer);
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      this.mediaRecorder.stop();
    }
  },
};
</script>

<style scoped>
/* The shell's .app-main carries the one gutter and .page the one title y
   (system_3 #9192, #9501): no root padding, no 100vh box (it scrolled 64 px
   past the content), nothing centred at page level (§3.114). */
.voice-commander {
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
}

/* Status Banner — one line, in words, with a retry, when the service does
   not answer (system_3 #11006; mirrors SystemHealth.vue's status-banner,
   same UX walk #11003). */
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

/* Record Card */
.record-card {
  background-color: var(--surface-card);
  /* Declares its ink: --surface-card is dark in BOTH themes, so the ambient
     light-theme ink would land ~#424242 on #424242 (#2415 / §3.18, #4483). */
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.record-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

.record-controls {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  flex-wrap: wrap;
}

/* .btn-record/.btn-cancel-record visuals now come from AspButton
   (:variant="recordState === 'recording' ? 'destructive' : 'primary'" / secondary). */

.recording-indicator {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--feedback-error);
  font-weight: 600;
}

.record-destination,
.held-back,
.stale-line {
  color: var(--text-muted);
  font-size: var(--text-sm);
  margin: var(--space-sm) 0 0 0;
}

.pulse-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-full);
  background-color: var(--feedback-error);
  animation: pulse 1s infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}

/* Messages Card */
.messages-card {
  background-color: var(--surface-card);
  /* Declares its ink: --surface-card is dark in BOTH themes, so the ambient
     light-theme ink would land ~#424242 on #424242 (#2415 / §3.18, #4483). */
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.messages-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

/* Messages' own header row carries the Process button (moved off the
   Filters card, system_3 #11006) beside its heading. */
.card-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.card-header-row h3 {
  margin: 0 0 var(--space-md) 0;
}

/* The recent-messages table's own th/td styling is retired — AspDataTable
   (#4278-A2) owns the table, header and cell treatment now. Only the cell
   CONTENT styles below (transcription clamp, status badge) survive, applied to
   the spans inside the cell slots. */
.transcription-cell {
  display: inline-block;
  max-width: 400px;
  word-break: break-word;
}

/* Status Badge */
.status-badge {
  font-size: var(--text-xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  font-weight: 600;
  text-transform: uppercase;
  white-space: nowrap;
}

.status-badge.pending {
  background-color: var(--text-muted);
  color: var(--text-on-dark);
}

.status-badge.processing {
  background-color: var(--brand-primary);
  color: var(--text-on-fixed-light);
}

.status-badge.completed {
  background-color: var(--feedback-success);
  color: var(--text-on-dark);
}

.status-badge.failed {
  background-color: var(--feedback-error);
  color: var(--text-on-dark);
}

.status-badge.open {
  background-color: #3b82f6;
  color: var(--text-on-dark);
}

.status-badge.in_progress {
  background-color: #eab308;
  color: #1a1a1a;
}

.status-badge.closed {
  background-color: var(--feedback-success);
  color: var(--text-on-dark);
}

/* Filter Card */
/* This card declares a background, so it declares the ink that goes on it —
   #2415 / §3.18. --surface-card is #424242 in BOTH themes, but without this
   line the card inherits the ambient ink, which in the LIGHT theme is also
   #424242. --text-muted is `color-mix(currentColor 88%, transparent)`, so the
   three filter captions resolved to #424242 at 88% on a #424242 card and
   measured 1.00:1 — invisible in the default theme, legible in dark, which is
   why only a both-themes walk finds it. Measured on the built page: the
   captions go 1.00:1 -> 8.23:1 in light, and 8.77:1 -> 11.44:1 in dark, where
   the ambient ink was already light but not this card's own. The defect
   predates this task; it is fixed here because the row it sits on is the row
   this task rebuilt. Five sibling cards in this file set --surface-card with
   no paired ink the same way — see #4483, which carries the measurements. */
.filter-card {
  background-color: var(--surface-card);
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.filter-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

.filter-controls {
  display: flex;
  align-items: flex-end;
  gap: var(--space-md);
  flex-wrap: wrap;
}

.filter-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
}

/* .filter-caption joins the selector because the two select captions had to
   stop being <label for>s when their controls became AspSelect (see the
   template note). Same declarations, so the three captions stay identical. */
.filter-group label,
.filter-caption {
  font-size: var(--text-xs);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  font-weight: 600;
}

/* `.filter-group input` and `.filter-group select` have both left this file.
   Neither was tidied away: AspInput and AspSelect each render their real
   control inside their own root, where this file's data-v scope attribute does
   not reach, so neither selector could still match. The 34px / --radius-md /
   --border-control box they used to hand-paint is what AspSelect's trigger
   already paints, which is why nothing replaces them. */


/* Tasks Card */
.tasks-card {
  background-color: var(--surface-card);
  /* Declares its ink: --surface-card is dark in BOTH themes, so the ambient
     light-theme ink would land ~#424242 on #424242 (#2415 / §3.18, #4483). */
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
  /* The table's card list below reads the card's own width (system_3 #13104). */
  container: tasks-card / inline-size;
}

.tasks-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

.tasks-table {
  width: 100%;
  border-collapse: collapse;
}

.tasks-table th {
  text-align: left;
  color: var(--text-muted);
  font-size: var(--text-xs);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: var(--space-xs) var(--space-sm);
  border-bottom: 2px solid var(--surface-card-inner);
}

.tasks-table td {
  padding: var(--space-sm);
  border-bottom: 1px solid var(--surface-card-inner);
  font-size: var(--text-sm);
  color: var(--text-on-dark);
  vertical-align: top;
}

.task-row {
  cursor: pointer;
  transition: background-color var(--transition-moderate);
}

.task-row:hover {
  background-color: var(--surface-card-inner);
}

.task-row.expanded {
  background-color: var(--surface-card-inner);
}

.id-col {
  width: 40px;
}

.id-cell {
  font-weight: 700;
  color: var(--text-muted);
  font-size: var(--text-sm);
  text-align: center;
}

.title-cell {
  max-width: 200px;
  word-break: break-word;
}

/* Priority Badge */
/* Priority (system_3 #13254, design_conventions §3.191): the word carries the level.
   Only `high` and `critical` get a chip (AspBadge `chip`, which owns its fill
   and ink); `medium`, the default, is plain text in the card's ink, and `low`
   sinks into muted ink. No route-local fill, so nothing here to fail AA. */
.priority-word--low {
  color: var(--text-muted);
}

/* Detail Row */
.detail-row td {
  padding: 0;
  border-bottom: 2px solid var(--surface-card-inner);
}

.task-detail {
  padding: var(--space-md) var(--space-lg);
  background-color: var(--surface-card-inner);
}

.detail-field {
  margin-bottom: var(--space-sm);
}

.detail-field strong {
  display: block;
  font-size: var(--text-xs);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  margin-bottom: var(--space-2xs);
}

.detail-field p {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--text-on-dark);
}

.detail-timestamps {
  display: flex;
  gap: var(--space-xl);
  flex-wrap: wrap;
  margin-top: var(--space-sm);
}

/* A field's name in the narrow card only; the table has its header row. */
.cell-label {
  display: none;
}

/* Action Buttons */
.actions-cell {
  white-space: nowrap;
}

/* The row actions (message delete, task close/reopen/delete, note delete) are
   AspButton variant="ghost" size="icon" — the DS owns paint, hover, focus ring
   and the 44px square target, so the former .btn-action / .btn-close-task /
   .btn-reopen-task / .btn-delete rules are deleted rather than reduced: a
   scoped rule here lands on the DS root and overrides the component the port
   just adopted. Two resting hues go with them — --feedback-success on close
   and a hardcoded #3b82f6 on reopen (off-token, which is its own reason to
   drop it). Whether an icon button should carry a semantic tone at all is the
   DS question filed from this task. */

/* Pagination */
.pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-md);
  margin-top: var(--space-lg);
}

/* .btn-page visuals now come from AspButton (variant="secondary" size="sm"). */

.page-info {
  font-size: var(--text-sm);
  color: var(--text-muted);
  font-weight: 600;
}

/* Notes Card */
.notes-card {
  background-color: var(--surface-card);
  /* Declares its ink: --surface-card is dark in BOTH themes, so the ambient
     light-theme ink would land ~#424242 on #424242 (#2415 / §3.18, #4483). */
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.notes-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

.notes-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.note-entry {
  background-color: var(--surface-card-inner);
  border-radius: var(--radius-lg);
  padding: var(--space-md);
  cursor: pointer;
  transition: background-color var(--transition-moderate);
}

.note-entry:hover {
  filter: brightness(1.05);
}

.note-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-xs);
}

.note-meta {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  flex-wrap: wrap;
}

.note-date {
  font-size: var(--text-xs);
  color: var(--text-muted);
  font-weight: 600;
}

.note-title {
  font-size: var(--text-base);
  font-weight: 600;
  color: var(--text-on-dark);
  margin-bottom: var(--space-xs);
}

.note-content {
  font-size: var(--text-sm);
  color: var(--text-on-dark);
  line-height: 1.5;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.note-content.expanded {
  -webkit-line-clamp: unset;
  overflow: visible;
}

.note-noted-at {
  font-size: var(--text-xs);
  color: var(--text-muted);
  margin-top: var(--space-xs);
  font-style: italic;
}

/* Mood Badge */
.mood-badge {
  font-size: var(--text-xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  font-weight: 600;
  text-transform: uppercase;
  white-space: nowrap;
}

.mood-badge.positive,
.mood-badge.grateful,
.mood-badge.excited {
  background-color: var(--feedback-success);
  color: var(--text-on-dark);
}

.mood-badge.neutral,
.mood-badge.reflective {
  background-color: #3b82f6;
  color: var(--text-on-dark);
}

.mood-badge.negative,
.mood-badge.frustrated,
.mood-badge.anxious {
  background-color: #f97316;
  color: var(--text-on-dark);
}

/* Tag Badge */
.tag-badge {
  font-size: var(--text-xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  background-color: var(--surface-card);
  color: var(--text-on-dark);
  font-weight: 500;
  border: 1px solid var(--border-card);
}

/* Vocabulary Card */
.vocabulary-card {
  background-color: var(--surface-card);
  /* Declares its ink: --surface-card is dark in BOTH themes, so the ambient
     light-theme ink would land ~#424242 on #424242 (#2415 / §3.18, #4483). */
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
}

.vocabulary-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
}

.vocabulary-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
}

.vocab-section {
  border-bottom: 1px solid var(--surface-card-inner);
  padding-bottom: var(--space-md);
}

.vocab-section:last-child {
  border-bottom: none;
  padding-bottom: 0;
}

.vocab-section-header {
  font-size: var(--text-sm);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-on-dark);
  margin-bottom: var(--space-xs);
}

.vocab-description {
  font-size: var(--text-sm);
  color: var(--text-muted);
  margin: 0 0 var(--space-sm) 0;
  line-height: 1.4;
}

.vocab-syntax {
  display: block;
  background-color: var(--surface-card-inner);
  color: var(--text-on-dark);
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  font-family: monospace;
  margin-bottom: var(--space-sm);
  word-break: break-word;
}

.vocab-fields {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.vocab-field {
  display: flex;
  align-items: baseline;
  gap: var(--space-sm);
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
  background-color: var(--surface-card-inner);
}

.vocab-field-name {
  font-size: var(--text-xs);
  font-weight: 700;
  text-transform: uppercase;
  color: var(--text-on-dark);
  min-width: 80px;
  flex-shrink: 0;
}

.vocab-field-syntax {
  font-size: var(--text-xs);
  color: var(--text-muted);
  font-family: monospace;
}

.vocab-table-group {
  margin-bottom: var(--space-md);
}

.vocab-table-group:last-child {
  margin-bottom: 0;
}

.vocab-table-name {
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--text-on-dark);
  text-transform: capitalize;
  margin-bottom: var(--space-xs);
}

.vocab-badges {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
  margin-top: var(--space-xs);
}

.vocab-examples {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.vocab-example {
  display: block;
  background-color: var(--surface-card-inner);
  color: var(--text-on-dark);
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  font-family: monospace;
  line-height: 1.5;
  word-break: break-word;
}

/* Mobile */
@media (max-width: 768px) {

  .filter-controls {
    flex-direction: column;
    align-items: stretch;
  }

  .card-header-row .btn-process {
    width: 100%;
  }

  .messages-table th:nth-child(2),
  .messages-table td:nth-child(2) {
    display: none;
  }

  .transcription-cell {
    max-width: 200px;
  }

  .tasks-table th:nth-child(4),
  .tasks-table td:nth-child(4),
  .tasks-table th:nth-child(5),
  .tasks-table td:nth-child(5) {
    display: none;
  }

  .title-cell {
    max-width: 120px;
  }

  .detail-timestamps {
    flex-direction: column;
    gap: var(--space-sm);
  }
}

/* The Tasks table as a card list (system_3 #13104, §3.114 D6 as §3.119 extends
   it). Below 640px of card width a row of eight columns does not fit: at 390
   the page scrolled sideways and the row's actions sat past the card's edge.
   Each row becomes a card, as AspDataTable's phone list draws one: the id and
   title top-left, the status top-right, the other fields stacked as
   label-value pairs (an empty one left out), the actions on their own line
   inside the card. Not AspDataTable itself: it has no detail row, and a click
   here opens the task's detail under its row. 640 is the DS's own card
   breakpoint (AspDataTable CARD_BREAKPOINT). */
@container tasks-card (width < 640px) {
  .tasks-table,
  .tasks-table tbody {
    display: block;
  }

  .tasks-table thead {
    display: none;
  }

  .tasks-table .task-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    column-gap: var(--space-sm);
    row-gap: var(--space-2xs);
    padding: var(--space-sm) var(--space-md);
    border-bottom: 1px solid var(--border-divider);
  }

  .tasks-table .task-row > td {
    padding: 0;
    border-bottom: none;
  }

  .tasks-table .task-row > .id-cell {
    grid-column: 1;
    text-align: left;
  }

  .tasks-table .task-row > .title-cell {
    grid-column: 2;
    max-width: none;
    overflow-wrap: anywhere;
  }

  .tasks-table .task-row > .status-cell {
    grid-column: 3;
  }

  /* Wins over the 768px rule above that hides Priority and Label columns:
     in the card they are lines, not columns, so they fit. */
  .tasks-table .task-row > td.secondary-cell {
    grid-column: 2 / -1;
    display: flex;
    align-items: baseline;
    gap: var(--space-sm);
  }

  /* Label and value as the DS card draws them (.data-table__card-label /
     __card-value), so this card and Recent Messages' read as one element
     (design ack c83155). */
  .tasks-table .task-row > td.secondary-cell > .cell-label {
    display: inline;
    flex: 0 0 auto;
    color: var(--text-muted);
    font-size: var(--text-xs);
  }

  .tasks-table .task-row > td.secondary-cell > .cell-value {
    flex: 1 1 auto;
    min-width: 0;
  }

  .tasks-table .task-row > td.secondary-cell.is-empty {
    display: none;
  }

  .tasks-table .task-row > .actions-cell {
    grid-column: 1 / -1;
    justify-self: end;
  }

  .tasks-table .detail-row,
  .tasks-table .detail-row > td {
    display: block;
  }
}
/* Below 640px a Try again is the one control of its banner or failed card, a
   labelled button alone in its slot, so it takes the 44px touch target at its
   natural width; unchanged from 640px up (§3.99 as amended by system_3 #14491;
   UX walk AA:1, system_3 #15183). Under its container's class, as on
   ReadState (#14329): AspButton's own `.btn--size-sm` 24px minimum has a
   class's weight too, and loads later. */
@media (max-width: 639.98px) {
  .status-banner .lone-retry {
    min-height: 44px;
  }
}
</style>
